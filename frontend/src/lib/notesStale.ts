/**
 * Meetings whose notes are older than their transcript: more was recorded with Keep recording after the notes
 * were written. The meeting page asks before rewriting them instead of doing it on its own, like a recorder you
 * stop and start, with the notes remade only when the user says so.
 */
const KEY = 'minuet.notesNeedRewrite';
const KEEP_MS = 14 * 24 * 60 * 60 * 1000;
export const NOTES_STALE_EVENT = 'minuet-notes-stale';

export type StaleNotes = { at: number; parts: number };

function read(): Record<string, StaleNotes> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}') as Record<string, StaleNotes>;
    const now = Date.now();
    return Object.fromEntries(Object.entries(raw).filter(([, e]) => typeof e?.at === 'number' && now - e.at < KEEP_MS));
  } catch {
    return {};
  }
}

function write(all: Record<string, StaleNotes>) {
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // Without storage the user can still press Rewrite notes themselves.
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(NOTES_STALE_EVENT));
}

export function markNotesNeedRewrite(meetingId: string, at = Date.now()) {
  const all = read();
  all[meetingId] = { at, parts: (all[meetingId]?.parts ?? 0) + 1 };
  write(all);
}

export function notesNeedRewrite(meetingId: string | null | undefined): StaleNotes | null {
  if (!meetingId) return null;
  return read()[meetingId] ?? null;
}

export function clearNotesNeedRewrite(meetingId: string | null | undefined) {
  if (!meetingId) return;
  const all = read();
  if (!(meetingId in all)) return;
  delete all[meetingId];
  write(all);
}
