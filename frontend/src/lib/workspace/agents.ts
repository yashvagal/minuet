import type { ActionItem, CalendarEvent, MeetingBundle } from './types';
import { BASE_SYSTEM, complete, gatherContext, listMeetings, loadMeeting, meetingAsText } from './ai';
import { BUILT_IN_RECIPES } from './recipes';
import { resolveDue } from './promiseLogic';
import { autoDraftOverdue, openLineFor, promiseViews } from './promises';
import { dueLabel, isoDay } from './promiseLogic';
import { invoke } from '@tauri-apps/api/core';
import { newId, readWorkspace, updateWorkspace, writeWorkspace } from './store';
import { checkDecisionConflicts, openConflicts } from './decisions';
import { COACH_PROMPT, coachChecks, coachStats, scorecardMarkdown } from './coach';

export type AgentScope = 'meeting' | 'event' | 'week' | 'day';

export type AgentDefinition = {
  id: string;
  name: string;
  scope: AgentScope;
  description: string;
  /** Runs by itself after each meeting is summarized unless the user turns it off. */
  autoByDefault: boolean;
};

export const AGENTS: AgentDefinition[] = [
  {
    id: 'enhance',
    name: 'Enhance my notes',
    scope: 'meeting',
    description: 'Turns the shorthand you jotted during the meeting into full notes, filled in from the transcript.',
    autoByDefault: true,
  },
  {
    id: 'actions',
    name: 'Promise keeper',
    scope: 'meeting',
    description: 'Pulls every commitment out of each meeting, works out who owes it and when, reminds you before yours slip, and drafts a follow-up when theirs do.',
    autoByDefault: true,
  },
  {
    id: 'follow-up',
    name: 'Follow-up writer',
    scope: 'meeting',
    description: 'Drafts the recap email to attendees as soon as the summary is ready.',
    autoByDefault: true,
  },
  {
    id: 'decisions',
    name: 'Decision log',
    scope: 'meeting',
    description: 'Keeps a record of what was decided, by whom, and why.',
    autoByDefault: false,
  },
  {
    id: 'conflicts',
    name: 'Decision conflict alerts',
    scope: 'meeting',
    description: 'Warns you when a meeting decides something that contradicts an earlier decision, like a date, price or owner that changed, with both decisions side by side.',
    autoByDefault: true,
  },
  {
    id: 'crm',
    name: 'CRM notes',
    scope: 'meeting',
    description: 'Writes deal and account notes (needs, objections, next step) for sales and investor calls.',
    autoByDefault: false,
  },
  {
    id: 'coach',
    name: 'Meeting coach',
    scope: 'meeting',
    description: 'After each call, a scorecard measured from the transcript (talk share, longest stretch, questions, cutting in, filler words, next steps), two quoted moments and one thing to try next time.',
    autoByDefault: true,
  },
  {
    id: 'brief',
    name: 'Pre-meeting brief',
    scope: 'event',
    description: 'Before a meeting with people from outside your company, recaps your history with them and what is still open. Runs on its own when notes use your Cloudflare account; otherwise press Brief me.',
    autoByDefault: true,
  },
  {
    id: 'daily',
    name: 'Daily brief',
    scope: 'day',
    description: "Each morning, a short brief of today's meetings, what happened since your last ones, what you owe and what you're waiting on. With Minuet Sync on, Claude reads it first for background on your work.",
    autoByDefault: true,
  },
  {
    id: 'weekly',
    name: 'Weekly digest',
    scope: 'week',
    description: 'Every Friday afternoon, a recap of your week: themes, decisions and what you owe.',
    autoByDefault: false,
  },
];

export function isAgentOn(agentId: string): boolean {
  const setting = readWorkspace('agentSettings')[agentId];
  const agent = AGENTS.find((a) => a.id === agentId);
  return setting ? setting.auto : !!agent?.autoByDefault;
}

async function saveRun(agentId: string, target: string, output: string, model?: string) {
  await updateWorkspace('agentRuns', (runs) => ({
    ...runs,
    [agentId]: { ...(runs[agentId] ?? {}), [target]: { at: new Date().toISOString(), output, model } },
  }));
}

function recipePrompt(slug: string): string {
  return BUILT_IN_RECIPES.find((r) => r.slug === slug)?.prompt ?? '';
}

type ParsedAction = { text: string; owner: string | null; due: string | null };

export function parseActionJson(text: string): ParsedAction[] {
  const match = text.match(/\[[\s\S]*\]/);
  if (!match) return [];
  try {
    const value: unknown = JSON.parse(match[0]);
    if (!Array.isArray(value)) return [];
    return value
      .map((item) => {
        const record = typeof item === 'object' && item !== null ? (item as Record<string, unknown>) : {};
        const task = typeof record.task === 'string' ? record.task.trim() : '';
        return {
          text: task,
          owner: typeof record.owner === 'string' && record.owner.trim() ? record.owner.trim() : null,
          due: typeof record.due === 'string' && record.due.trim() ? record.due.trim() : null,
        };
      })
      .filter((item) => item.text.length > 0);
  } catch {
    return [];
  }
}

async function runActions(meeting: MeetingBundle, context: string) {
  const me = readWorkspace('profile').name.trim();
  const reply = await complete(
    `${BASE_SYSTEM} Output only JSON.`,
    `${context}\n\nList every commitment someone made in this meeting (things they said they would do, send, check or decide) as a JSON array of objects with keys "task" (short, starting with a verb, keeping names, numbers and documents), "owner" (the person who will do it: their name, "Me" when the note taker${me ? ` (${me})` : ''} committed, or null if no one took it) and "due" (the timing exactly as said, like "Friday", "by the 10th" or "next week", or null). Do not list ideas or suggestions no one took on. Return [] if there are none.`
  );
  const parsed = parseActionJson(reply.text);
  const fallback = parsed.length ? parsed : meeting.action_items.map((text) => ({ text, owner: null, due: null }));
  await updateWorkspace('actionItems', (items) => {
    const existing = new Set(items.filter((i) => i.meetingId === meeting.id).map((i) => i.text.toLowerCase()));
    const added: ActionItem[] = fallback
      .filter((item) => !existing.has(item.text.toLowerCase()))
      .map((item) => ({
        id: newId('act'),
        text: item.text,
        owner: item.owner,
        due: item.due,
        dueAt: resolveDue(item.due, new Date(meeting.started_at)),
        meetingAt: meeting.started_at,
        meetingId: meeting.id,
        meetingTitle: meeting.title,
        done: false,
        createdAt: new Date().toISOString(),
      }));
    return [...added, ...items];
  });
  const lines = fallback.map((item) => `- ${item.owner ? `[${item.owner}] ` : ''}${item.text}${item.due ? ` (due ${item.due})` : ''}`);
  await saveRun('actions', meeting.id, lines.length ? lines.join('\n') : 'No action items in this meeting.', reply.model);
}

/** Runs one agent on one meeting and stores the result. */
export async function runMeetingAgent(agentId: string, meetingId: string): Promise<string> {
  const meeting = await loadMeeting(meetingId);
  if (!meeting) throw new Error('That meeting no longer exists.');
  const link = readWorkspace('meetingLinks')[meetingId];
  const context = meetingAsText(meeting, link);
  if (agentId === 'actions') {
    await runActions(meeting, context);
    return readWorkspace('agentRuns').actions?.[meetingId]?.output ?? '';
  }
  if (agentId === 'conflicts') {
    const { output, found, model } = await checkDecisionConflicts(meeting);
    await saveRun('conflicts', meetingId, output, model);
    if (found.length && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('minuet-decision-conflict', { detail: found }));
    }
    return output;
  }
  if (agentId === 'coach') {
    const stats = await coachStats(meetingId);
    if (!stats || (stats.my_talk_share === null && stats.questions === 0)) {
      const output = 'Not enough of your own speech in this meeting to coach on.';
      await saveRun('coach', meetingId, output);
      return output;
    }
    const scorecard = scorecardMarkdown(coachChecks(stats, meeting.action_items.length));
    const reply = await complete(BASE_SYSTEM, `${context}\n\nScorecard for Me:\n${scorecard}\n\n${COACH_PROMPT}`);
    const output = `${scorecard}\n\n${reply.text.trim()}`;
    await saveRun('coach', meetingId, output, reply.model);
    return output;
  }
  if (agentId === 'enhance') {
    const mine = readWorkspace('myNotes')[meetingId] || meeting.notes_markdown;
    if (!mine?.trim()) {
      const output = 'You did not take notes in this meeting, so there is nothing to enhance. The summary covers it.';
      await saveRun('enhance', meetingId, output);
      return output;
    }
    const reply = await complete(BASE_SYSTEM, `${context}\n\n${ENHANCE_PROMPT}`);
    await saveRun('enhance', meetingId, reply.text, reply.model);
    return reply.text;
  }
  const slug = agentId === 'follow-up' ? 'follow-up' : agentId;
  const prompt = recipePrompt(slug);
  if (!prompt) throw new Error(`Unknown agent ${agentId}`);
  const reply = await complete(BASE_SYSTEM, `${context}\n\n${prompt}`);
  await saveRun(agentId, meetingId, reply.text, reply.model);
  return reply.text;
}

/** Before a meeting: what you know about these attendees from past notes. */
export async function runBrief(event: CalendarEvent): Promise<string> {
  const others = event.attendees.filter((a) => !a.self);
  const links = readWorkspace('meetingLinks');
  const emails = new Set(others.map((a) => a.email.toLowerCase()));
  const related = Object.entries(links)
    .filter(([, link]) => link.attendees.some((a) => emails.has(a.email.toLowerCase())) || link.title.trim().toLowerCase() === event.title.trim().toLowerCase())
    .map(([id]) => id);
  const query = `${event.title} ${others.map((a) => `${a.name ?? ''} ${a.email}`).join(' ')}`;
  const { text, used } = await gatherContext(query, { meetingIds: related.length ? related : undefined, maxMeetings: 6 });
  const header = `Upcoming meeting: ${event.title}\nWhen: ${new Date(event.start).toLocaleString()}\nAttendees: ${others.map((a) => a.name ?? a.email).join(', ') || 'none listed'}\n${event.description ? `Invite notes: ${event.description.slice(0, 1500)}\n` : ''}`;
  const material = used.length ? text : 'There are no earlier Minuet notes with these people.';
  const reply = await complete(
    BASE_SYSTEM,
    `${header}\n\nEarlier meetings:\n${material}\n\n${recipePrompt('prep')} If there are no earlier notes, say so in one line and suggest three good opening questions based on the invite.`
  );
  await saveRun('brief', event.key, reply.text, reply.model);
  return reply.text;
}

/** Upcoming meetings (next 3 hours) with someone from another company and no brief yet. */
export function meetingsNeedingBriefs(events: CalendarEvent[], now: number, done: Record<string, unknown>): CalendarEvent[] {
  return events.filter((event) => {
    const start = new Date(event.start).getTime();
    if (!Number.isFinite(start) || start < now || start - now > 3 * 3_600_000 || done[event.key]) return false;
    const mine = event.attendees.find((a) => a.self)?.email.split('@')[1]?.toLowerCase();
    const others = event.attendees.filter((a) => !a.self);
    return others.some((a) => {
      const domain = a.email.split('@')[1]?.toLowerCase();
      return !!domain && domain !== mine && !domain.endsWith('calendar.google.com') && !domain.includes('resource.');
    });
  });
}

/** Briefs only run on their own on the user's Cloudflare account: on the built-in model they'd take minutes each. */
async function autoBriefs(max: number): Promise<number> {
  const cloud = await invoke<{ connected: boolean }>('cloud_notes_status').catch(() => null);
  if (!cloud?.connected) return 0;
  const due = meetingsNeedingBriefs(readWorkspace('calendarCache').events, Date.now(), readWorkspace('agentRuns').brief ?? {}).slice(0, max);
  let ran = 0;
  for (const event of due) {
    if (await engineBusy()) break;
    try {
      await runBrief(event);
      ran++;
    } catch (error) {
      console.warn('Pre-meeting brief failed', error);
      break;
    }
  }
  return ran;
}

export async function runWeekly(): Promise<string> {
  const { text, used } = await gatherContext('', { sinceDays: 7, maxMeetings: 20, maxChars: 150_000 });
  if (!used.length) {
    const output = 'No meetings in the last 7 days.';
    await saveRun('weekly', 'latest', output);
    return output;
  }
  const reply = await complete(BASE_SYSTEM, `${text}\n\n${recipePrompt('weekly')}`);
  await saveRun('weekly', 'latest', reply.text, reply.model);
  return reply.text;
}

const DAILY_PROMPT = [
  'Write my daily brief in Markdown with exactly these sections:',
  '## Today: each meeting with its time and who is in it, plus one line on what to bring or follow up from the open items listed.',
  '## Since last time: 2-5 bullets on what happened in my recent meetings (decisions, numbers, names), most important first.',
  '## You owe: my promises that are due soon or late, with the person and the day.',
  "## Waiting on: what others owe me that is late.",
  '## Decisions that changed: only if any are listed below, one line each; leave this section out when there are none.',
  'Use only the material below. Keep it short. If a section has nothing, write "Nothing."',
].join(' ');

/** Start of the last workday before today (Friday when today is Monday). */
function lastWorkdayStart(now: Date): Date {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  d.setDate(d.getDate() - (d.getDay() === 1 ? 3 : d.getDay() === 0 ? 2 : 1));
  return d;
}

/** The morning brief: written on this computer, kept in Agents, and sent to Minuet Sync when Sync is on. */
export async function runDaily(now = new Date()): Promise<string> {
  const day = isoDay(now);
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const since = lastWorkdayStart(now);
  const links = readWorkspace('meetingLinks');

  const recent = (await listMeetings())
    .filter((m) => {
      const t = new Date(m.started_at).getTime();
      return t >= since.getTime() && t < todayStart.getTime();
    })
    .slice(0, 8);
  const recentText: string[] = [];
  for (const item of recent) {
    const meeting = await loadMeeting(item.id);
    if (meeting) recentText.push(meetingAsText(meeting, links[item.id], { transcript: false }).slice(0, 6000));
  }

  const events = readWorkspace('calendarCache')
    .events.filter((e: CalendarEvent) => !e.allDay && isoDay(new Date(e.start)) === day)
    .sort((a: CalendarEvent, b: CalendarEvent) => a.start.localeCompare(b.start));
  const eventLines = events.map((e: CalendarEvent) => {
    const who = e.attendees.filter((a) => !a.self).map((a) => a.name ?? a.email).join(', ');
    const open = openLineFor(e);
    return `- ${new Date(e.start).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} ${e.title}${who ? ` (with ${who})` : ''}${open ? `. ${open}` : ''}`;
  });

  const views = promiseViews(readWorkspace('actionItems'), now).filter((v) => !v.done);
  const promiseLine = (v: (typeof views)[number]) =>
    `- ${v.text}${v.owner && v.direction === 'theirs' ? ` (${v.owner})` : ''}${v.dueDay ? `, due ${dueLabel(v.dueDay, now)}` : ''} [from ${v.meetingTitle}]`;
  const mine = views.filter((v) => v.direction === 'mine' && (v.state === 'overdue' || v.state === 'today' || v.state === 'soon')).slice(0, 12);
  const theirs = views.filter((v) => v.direction === 'theirs' && v.state === 'overdue').slice(0, 12);

  const material = [
    `Today is ${now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}.`,
    `Today's calendar:\n${eventLines.join('\n') || 'No meetings on the calendar.'}`,
    `Recent meetings:\n${recentText.join('\n\n---\n\n') || 'No meetings since the last workday.'}`,
    `My promises due soon or late:\n${mine.map(promiseLine).join('\n') || 'None.'}`,
    `Others' late promises to me:\n${theirs.map(promiseLine).join('\n') || 'None.'}`,
    `Decisions that changed (a later meeting contradicts an earlier one):\n${
      openConflicts()
        .slice(0, 6)
        .map((c) => `- ${c.why} (${c.meetingTitle}; earlier in ${c.earlier.title})`)
        .join('\n') || 'None.'
    }`,
  ].join('\n\n');

  const reply = await complete(BASE_SYSTEM, `${material}\n\n${DAILY_PROMPT}`);
  const text = `# Daily brief, ${now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}\n\n${reply.text.trim()}`;
  await saveRun('daily', day, text, reply.model);
  try {
    await invoke<boolean>('integrations_send_brief', { day, text });
  } catch (error) {
    console.warn('Daily brief sync failed', error);
  }
  return text;
}

const ENHANCE_PROMPT = [
  'Turn "My notes" into complete meeting notes.',
  'Keep every point I wrote, in my words and in my order, as **bold** bullets: they show what I thought mattered.',
  'Under each, add the supporting detail from the transcript as plain sub-bullets (who said what, numbers, reasons).',
  'Then add short sections for anything important I did not write down: "Also discussed", "Decisions", "Action items" (owner and due date) and "Open questions".',
  'Do not repeat yourself and do not invent anything.',
].join(' ');

let autoRunning = false;

/**
 * Runs the agents that are switched on for meetings from the last 3 days that have a summary and haven't
 * been handled yet. One meeting at a time so a local model is never asked for two things at once.
 */
/** Notes come first: agents wait while a meeting records or its notes are being written (same model). */
async function engineBusy(): Promise<boolean> {
  try {
    return await invoke<boolean>('summary_engine_busy');
  } catch {
    return false;
  }
}

export async function runAutoAgents(): Promise<number> {
  if (autoRunning) return 0;
  autoRunning = true;
  let ran = 0;
  try {
    const enabled = AGENTS.filter((a) => a.scope === 'meeting' && isAgentOn(a.id));
    if (!enabled.length) return 0;
    let since = readWorkspace('agentsAutoSince');
    if (!since) {
      since = new Date().toISOString();
      await writeWorkspace('agentsAutoSince', since);
    }
    const cutoff = Math.max(Date.now() - 3 * 86_400_000, new Date(since).getTime() - 30 * 60_000);
    const meetings = (await listMeetings()).filter((m) => new Date(m.started_at).getTime() >= cutoff);
    for (const item of meetings) {
      const runs = readWorkspace('agentRuns');
      const pending = enabled.filter((agent) => !runs[agent.id]?.[item.id]);
      if (!pending.length) continue;
      const meeting = await loadMeeting(item.id);
      if (!meeting?.summary_markdown) continue;
      for (const agent of pending) {
        if (await engineBusy()) return ran;
        try {
          await runMeetingAgent(agent.id, item.id);
          ran++;
        } catch (error) {
          await saveRun(agent.id, item.id, `Couldn't run: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
    if (await engineBusy()) return ran;
    if (isAgentOn('actions')) ran += await autoDraftOverdue(2);
    if (isAgentOn('brief')) ran += await autoBriefs(2);
    if (isAgentOn('daily')) {
      const now = new Date();
      if (now.getHours() >= 7 && !readWorkspace('agentRuns').daily?.[isoDay(now)]) {
        await runDaily(now);
        ran++;
      }
    }
    if (isAgentOn('weekly')) {
      const now = new Date();
      const last = readWorkspace('agentRuns').weekly?.latest?.at;
      const fridayAfternoon = now.getDay() === 5 && now.getHours() >= 15;
      if (fridayAfternoon && (!last || Date.now() - new Date(last).getTime() > 2 * 86_400_000)) {
        await runWeekly();
        ran++;
      }
    }
  } finally {
    autoRunning = false;
  }
  return ran;
}
