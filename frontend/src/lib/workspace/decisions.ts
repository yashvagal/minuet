import type { DecisionConflict, DecisionEntry, MeetingBundle } from './types';
import { BASE_SYSTEM, complete, listMeetings, loadMeeting } from './ai';
import { newId, readWorkspace, updateWorkspace } from './store';

const LOOKBACK_DAYS = 90;
const MAX_EARLIER_MEETINGS = 60;
const MAX_PAIRS = 8;

const STOP = new Set(
  'the a an and or of to in on for with from at by as is are be will we our us it its this that these those they them their not no yes all any each per via into over under than then so do does did done use using used'.split(' ')
);

/** Items under a Decisions heading in the notes, as plain text. */
export function decisionsIn(markdown: string | null | undefined): string[] {
  if (!markdown) return [];
  const out: string[] = [];
  let inside = false;
  for (const raw of markdown.split('\n')) {
    const line = raw.trim();
    const heading = line.startsWith('#') || (line.startsWith('**') && line.endsWith('**') && line.length > 4);
    if (heading) {
      const name = line.replace(/^#+/, '').replace(/\*/g, '').trim().toLowerCase();
      inside = name.includes('decision') || name.includes('agreed');
      continue;
    }
    if (!inside) continue;
    const item = line.match(/^(?:[-*•]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/)?.[1]?.replace(/\*\*/g, '').trim();
    if (item && !/^(none|n\/a|no decisions?)\.?$/i.test(item)) out.push(item);
  }
  return out.slice(0, 30);
}

function terms(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[a-z0-9$%][a-z0-9$%.'-]*/g) ?? []).filter((w) => w.length >= 3 && !STOP.has(w)));
}

export type Pair = { decision: string; earlier: { meetingId: string; title: string; at: string; decision: string } };

/** Earlier decisions about the same thing (sharing at least two meaningful words), closest first. */
export function candidatePairs(decisions: string[], earlier: Record<string, DecisionEntry>, excludeId: string, before: string): Pair[] {
  const scored: { score: number; pair: Pair }[] = [];
  const cutoff = new Date(before).getTime();
  for (const decision of decisions) {
    const mine = terms(decision);
    for (const [meetingId, entry] of Object.entries(earlier)) {
      if (meetingId === excludeId || new Date(entry.at).getTime() >= cutoff) continue;
      for (const old of entry.decisions) {
        let shared = 0;
        for (const t of terms(old)) if (mine.has(t)) shared++;
        if (shared >= 2) scored.push({ score: shared, pair: { decision, earlier: { meetingId, title: entry.title, at: entry.at, decision: old } } });
      }
    }
  }
  scored.sort((a, b) => b.score - a.score || new Date(b.pair.earlier.at).getTime() - new Date(a.pair.earlier.at).getTime());
  return scored.slice(0, MAX_PAIRS).map((s) => s.pair);
}

export function parseVerdicts(text: string): { n: number; conflict: boolean; why: string }[] {
  const match = text.match(/\[[\s\S]*\]/);
  if (!match) return [];
  try {
    const value: unknown = JSON.parse(match[0]);
    if (!Array.isArray(value)) return [];
    return value
      .map((item) => {
        const r = typeof item === 'object' && item !== null ? (item as Record<string, unknown>) : {};
        return { n: Number(r.pair), conflict: r.conflict === true, why: typeof r.why === 'string' ? r.why.trim() : '' };
      })
      .filter((v) => Number.isInteger(v.n) && v.n >= 1);
  } catch {
    return [];
  }
}

/** Fills the decision index for recent meetings that aren't in it yet (older summaries, imports). */
async function backfill(excludeId: string): Promise<Record<string, DecisionEntry>> {
  const index = { ...readWorkspace('decisionIndex') };
  const cutoff = Date.now() - LOOKBACK_DAYS * 86_400_000;
  const recent = (await listMeetings()).filter((m) => new Date(m.started_at).getTime() >= cutoff && m.id !== excludeId).slice(0, MAX_EARLIER_MEETINGS);
  const missing = recent.filter((m) => !index[m.id]);
  for (const m of missing) {
    const full = await loadMeeting(m.id);
    if (!full) continue;
    index[m.id] = { title: full.title, at: full.started_at, decisions: decisionsIn(full.summary_markdown) };
  }
  if (missing.length) await updateWorkspace('decisionIndex', (current) => ({ ...index, ...current }));
  return index;
}

const PROMPT = `Each numbered pair below has a decision from the latest meeting and an earlier decision from another meeting.
For each pair, say whether the new decision contradicts or quietly changes the earlier one (a different date, number, owner, scope, choice or direction). Restating, adding detail or following through is not a conflict.
Output only JSON: an array of objects with keys "pair" (the number), "conflict" (true or false) and "why" (one short sentence naming what changed, like "Launch moved from Feb 1 to Jan 15"; empty when false).`;

/** Checks one meeting's decisions against earlier meetings. Returns the conflicts found (also saved). */
export async function checkDecisionConflicts(meeting: MeetingBundle): Promise<{ output: string; found: DecisionConflict[]; model?: string }> {
  const decisions = decisionsIn(meeting.summary_markdown);
  await updateWorkspace('decisionIndex', (index) => ({ ...index, [meeting.id]: { title: meeting.title, at: meeting.started_at, decisions } }));
  if (!decisions.length) return { output: 'No decisions in this meeting to check.', found: [] };
  const index = await backfill(meeting.id);
  const pairs = candidatePairs(decisions, index, meeting.id, meeting.started_at);
  if (!pairs.length) return { output: `Checked ${decisions.length} decision${decisions.length === 1 ? '' : 's'}. Nothing earlier covers the same ground.`, found: [] };

  const list = pairs
    .map((p, i) => `${i + 1}. New (${meeting.title}): ${p.decision}\n   Earlier (${p.earlier.title}, ${new Date(p.earlier.at).toLocaleDateString()}): ${p.earlier.decision}`)
    .join('\n');
  const reply = await complete(`${BASE_SYSTEM} Output only JSON.`, `${PROMPT}\n\n${list}`);
  const verdicts = parseVerdicts(reply.text);
  const known = new Set(readWorkspace('decisionConflicts').map((c) => `${c.meetingId}|${c.decision}|${c.earlier.decision}`));
  const found: DecisionConflict[] = verdicts
    .filter((v) => v.conflict && pairs[v.n - 1])
    .map((v) => {
      const p = pairs[v.n - 1];
      return {
        id: newId('dec'),
        meetingId: meeting.id,
        meetingTitle: meeting.title,
        at: meeting.started_at,
        decision: p.decision,
        earlier: p.earlier,
        why: v.why || 'This changes an earlier decision.',
        dismissed: false,
      };
    })
    .filter((c) => !known.has(`${c.meetingId}|${c.decision}|${c.earlier.decision}`));
  if (found.length) await updateWorkspace('decisionConflicts', (list) => [...found, ...list].slice(0, 200));

  const output = found.length
    ? found
        .map((c) => `**${c.why}**\n- Now: ${c.decision}\n- Before (${c.earlier.title}, ${new Date(c.earlier.at).toLocaleDateString()}): ${c.earlier.decision}`)
        .join('\n\n')
    : `Checked ${decisions.length} decision${decisions.length === 1 ? '' : 's'} against earlier meetings. No conflicts.`;
  return { output, found, model: reply.model };
}

export function openConflicts(): DecisionConflict[] {
  return readWorkspace('decisionConflicts').filter((c) => !c.dismissed);
}

export async function dismissConflict(id: string): Promise<void> {
  await updateWorkspace('decisionConflicts', (list) => list.map((c) => (c.id === id ? { ...c, dismissed: true } : c)));
}
