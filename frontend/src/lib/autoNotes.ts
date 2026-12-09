/**
 * Meetings saved from a recording whose notes haven't been started yet. The meeting page starts them the
 * first time it opens the meeting, even if the user went somewhere else before the page loaded.
 */
const KEY = 'minuet.autoNotesPending';
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** A number is a new meeting; an object with rewrite marks notes to write again (after Resume). */
type Entry = number | { at: number; rewrite: true };
type Pending = Record<string, Entry>;

const at = (e: Entry) => (typeof e === 'number' ? e : e.at);

function read(): Pending {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}') as Pending;
    const now = Date.now();
    return Object.fromEntries(
      Object.entries(raw).filter(([, e]) => (typeof e === 'number' || typeof e?.at === 'number') && now - at(e) < KEEP_MS),
    );
  } catch {
    return {};
  }
}

function write(pending: Pending) {
  try {
    const recent = Object.entries(pending).sort((a, b) => at(b[1]) - at(a[1])).slice(0, 20);
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(recent)));
  } catch {
    // Without storage the page still starts notes when it is opened straight from the recording.
  }
}

export function markAutoNotesPending(meetingId: string, opts: { rewrite?: boolean } = {}) {
  write({ ...read(), [meetingId]: opts.rewrite ? { at: Date.now(), rewrite: true } : Date.now() });
}

/** The meeting already had notes and got more transcript (Resume): write them again. */
export function isAutoNotesRewrite(meetingId: string | null | undefined): boolean {
  if (!meetingId) return false;
  const e = read()[meetingId];
  return typeof e === 'object' && e !== null && e.rewrite === true;
}

export function isAutoNotesPending(meetingId: string | null | undefined): boolean {
  return !!meetingId && meetingId in read();
}

export function clearAutoNotesPending(meetingId: string | null | undefined) {
  if (!meetingId) return;
  const pending = read();
  if (!(meetingId in pending)) return;
  delete pending[meetingId];
  write(pending);
}
