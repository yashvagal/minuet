import { invoke } from '@tauri-apps/api/core';

import { updateWorkspace } from './store';
import type { Attendee, MeetingLink } from './types';

export type LearnedSpelling = { term: string; sounds_like: string[] };

/**
 * A rough sound-alike key for names, so a name the transcript misheard can be matched to the real one:
 * "Google" and "Gokul", "Yulia" and "Julia", "Shalel" and "Shoale" come out the same.
 */
export function soundKey(word: string): string {
  let w = word
    .toLowerCase()
    .normalize('NFD')
    .replace(/[^a-z]/g, '');
  if (!w) return '';
  w = w
    .replace(/^y/, 'j')
    .replace(/^chr/, 'kr')
    .replace(/ph/g, 'f')
    .replace(/sh|sch|ch/g, 'x');
  const classes: Record<string, string> = {
    b: 'p', p: 'p', f: 'p', v: 'p',
    c: 'k', g: 'k', k: 'k', q: 'k', j: 'j',
    s: 's', z: 's', x: 'x',
    d: 't', t: 't',
    l: 'l', m: 'n', n: 'n', r: 'r',
  };
  let key = '';
  for (const ch of w) {
    const c = classes[ch];
    if (c && !key.endsWith(c)) key += c;
  }
  return key;
}

function levenshtein(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const here = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = here;
    }
  }
  return row[b.length];
}

/** Names from a calendar invite worth learning: real names, not usernames, IDs or room names with numbers. */
export function learnableNames(attendees: Attendee[]): string[] {
  const names = new Set<string>();
  for (const a of attendees) {
    if (a.self) continue;
    const name = (a.name ?? '').replace(/\s+/g, ' ').trim();
    if (name.length < 2 || name.length > 40) continue;
    if (/[\d@_/\\]/.test(name) || !/\p{L}/u.test(name)) continue;
    const local = a.email.split('@')[0]?.toLowerCase() ?? '';
    // A "name" that is just the address's user part, all lower case, is a username.
    if (!name.includes(' ') && name === name.toLowerCase() && name.toLowerCase() === local) continue;
    names.add(name);
  }
  return Array.from(names);
}

/**
 * Words the speech model should lean toward on this call: the invite's names (whole, and each first or last
 * name on its own, since people say "Gokul", not "Gokul Mohanty"), names in the title, and your own name and
 * company. Most important first.
 */
export function meetingBoostTerms(
  link: MeetingLink | null | undefined,
  extra: { titleWords?: string[]; myName?: string; company?: string } = {}
): string[] {
  const out: string[] = [];
  for (const name of learnableNames(link?.attendees ?? [])) {
    out.push(name);
    for (const part of name.split(' ')) if (part.length >= 3) out.push(part);
  }
  out.push(...(extra.titleWords ?? []));
  if (extra.myName?.trim()) out.push(extra.myName.trim(), ...extra.myName.trim().split(/\s+/).filter((p) => p.length >= 3));
  if (extra.company?.trim()) out.push(extra.company.trim());
  const seen = new Set<string>();
  return out.filter((t) => {
    const k = t.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Adds the names on a linked calendar invite to the dictionary (only when "Learn from my corrections" is on). */
export async function learnNamesFromInvite(link: MeetingLink | null | undefined): Promise<void> {
  const names = learnableNames(link?.attendees ?? []);
  if (!names.length) return;
  try {
    await invoke<string[]>('dictionary_learn', {
      entries: names.map((term) => ({ term, sounds_like: [] })),
      source: 'calendar invite',
    });
  } catch {
    // Learning is a bonus; the meeting is linked either way.
  }
}

/**
 * Words in the transcript that sound like one of the known names but aren't spelled like it, for example
 * "Google" for Gokul. Only capitalized words that never appear in lower case (so not everyday words).
 * These go to the notes model as hints, never as automatic replacements.
 */
export function possibleMishearings(transcript: string, names: string[]): { heard: string; name: string }[] {
  const firstNames = new Map<string, string>();
  for (const full of names) {
    for (const part of full.split(/\s+/)) {
      const clean = part.replace(/[^\p{L}'-]/gu, '');
      if (clean.length < 3 || clean[0] !== clean[0].toUpperCase()) continue;
      const key = soundKey(clean);
      if (key.length >= 2 && !firstNames.has(key)) firstNames.set(key, clean);
    }
  }
  if (!firstNames.size) return [];
  const known = new Set(names.flatMap((n) => n.toLowerCase().split(/\s+/)));
  const lower = new Set<string>();
  const capitalized = new Map<string, number>();
  for (const word of transcript.match(/[\p{L}][\p{L}'-]*/gu) ?? []) {
    if (word[0] === word[0].toLowerCase()) lower.add(word.toLowerCase());
    else capitalized.set(word, (capitalized.get(word) ?? 0) + 1);
  }
  const found: { heard: string; name: string }[] = [];
  for (const [word] of Array.from(capitalized.entries()).sort((a, b) => b[1] - a[1])) {
    const low = word.toLowerCase();
    if (word.length < 3 || known.has(low) || lower.has(low)) continue;
    const name = firstNames.get(soundKey(word));
    if (!name || Math.abs(name.length - word.length) > 3) continue;
    found.push({ heard: word, name });
    if (found.length >= 8) break;
  }
  return found;
}

function words(line: string): string[] {
  return line.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? [];
}

/** Word swaps between two versions of a line: 1 for 1, or 2 heard words fixed into 1 ("Q2 L" to "QTL"). */
function swaps(before: string[], after: string[]): [string, string][] {
  const n = before.length;
  const m = after.length;
  if (!n || !m || n * m > 40_000) return [];
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = before[i] === after[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out: [string, string][] = [];
  let i = 0;
  let j = 0;
  let gone: string[] = [];
  let added: string[] = [];
  const flush = () => {
    if (added.length === 1 && (gone.length === 1 || gone.length === 2)) out.push([gone.join(' '), added[0]]);
    gone = [];
    added = [];
  };
  while (i < n || j < m) {
    if (i < n && j < m && before[i] === after[j]) {
      flush();
      i++;
      j++;
    } else if (j < m && (i >= n || lcs[i][j + 1] >= lcs[i + 1][j])) {
      added.push(after[j++]);
    } else {
      gone.push(before[i++]);
    }
  }
  flush();
  return out;
}

function looksLikeFix(heard: string, fixed: string): boolean {
  if (heard === fixed || fixed.length < 2 || fixed.length > 40) return false;
  // A name or a term: capitals or digits. Plain rewording ("fast" to "quick") is never learned.
  if (!/[\p{Lu}\d]/u.test(fixed)) return false;
  const a = heard.toLowerCase().replace(/\s+/g, '');
  const b = fixed.toLowerCase();
  if (a === b) return /\p{Lu}/u.test(fixed.slice(1)); // "qtl" to "QTL" yes; "the" to "The" no
  if (soundKey(heard) && soundKey(heard) === soundKey(fixed)) return true;
  return levenshtein(a, b) <= Math.max(1, Math.floor(Math.max(a.length, b.length) * 0.4));
}

/**
 * Spellings the user fixed by editing the notes: lines that changed a little, compared word by word.
 * Big rewrites teach nothing (too many lines changed) and are skipped.
 */
export function noteEditCorrections(before: string, after: string): LearnedSpelling[] {
  const oldLines = before.split('\n').map((l) => l.trim()).filter(Boolean);
  const newLines = after.split('\n').map((l) => l.trim()).filter(Boolean);
  const oldSet = new Set(oldLines);
  const newSet = new Set(newLines);
  const removed = oldLines.filter((l) => !newSet.has(l)).map(words);
  const added = newLines.filter((l) => !oldSet.has(l)).map(words);
  if (!removed.length || !added.length || removed.length > 150 || added.length > 150) return [];
  const learned = new Map<string, Set<string>>();
  for (const line of added) {
    let best: string[] | null = null;
    let bestScore = 0;
    const mine = new Set(line.map((w) => w.toLowerCase()));
    for (const candidate of removed) {
      const shared = candidate.filter((w) => mine.has(w.toLowerCase())).length;
      const score = shared / Math.max(candidate.length, line.length);
      if (score > bestScore) {
        bestScore = score;
        best = candidate;
      }
    }
    if (!best || bestScore < 0.5) continue;
    for (const [heard, fixed] of swaps(best, line)) {
      if (!looksLikeFix(heard, fixed)) continue;
      const heardAs = learned.get(fixed) ?? new Set<string>();
      if (heard.toLowerCase() !== fixed.toLowerCase()) heardAs.add(heard);
      learned.set(fixed, heardAs);
    }
  }
  return Array.from(learned.entries())
    .slice(0, 15)
    .map(([term, heard]) => ({ term, sounds_like: Array.from(heard) }));
}

/** Sends spellings fixed in the notes to the dictionary (when "Learn from my corrections" is on). */
export async function learnFromNoteEdit(before: string, after: string): Promise<string[]> {
  const entries = noteEditCorrections(before, after);
  if (!entries.length) return [];
  try {
    return await invoke<string[]>('dictionary_learn', { entries, source: 'notes edit' });
  } catch {
    return [];
  }
}

/**
 * After the user saves notes they edited by hand: learn the spellings they fixed, and keep the notes as an
 * example of how they like notes written (the last 3 meetings). Returns the newly learned terms.
 */
export async function learnFromEditedNotes(meetingId: string, before: string, after: string): Promise<string[]> {
  if (!after.trim() || before.trim() === after.trim()) return [];
  const learned = await learnFromNoteEdit(before, after);
  await updateWorkspace('noteExamples', (list) => [
    ...list.filter((e) => e.meetingId !== meetingId).slice(-2),
    { meetingId, markdown: after.slice(0, 2500), at: new Date().toISOString() },
  ]);
  return learned;
}
