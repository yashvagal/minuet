/**
 * Meetings saved from a recording whose notes haven't been started yet. The meeting page starts them the
 * first time it opens the meeting, even if the user went somewhere else before the page loaded.
 */
const KEY = 'minuet.autoNotesPending';
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

type Pending = Record<string, number>;

function read(): Pending {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}') as Pending;
    const now = Date.now();
    return Object.fromEntries(Object.entries(raw).filter(([, at]) => typeof at === 'number' && now - at < KEEP_MS));
  } catch {
    return {};
  }
}

function write(pending: Pending) {
  try {
    const recent = Object.entries(pending).sort((a, b) => b[1] - a[1]).slice(0, 20);
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(recent)));
  } catch {
    // Without storage the page still starts notes when it is opened straight from the recording.
  }
}

export function markAutoNotesPending(meetingId: string) {
  write({ ...read(), [meetingId]: Date.now() });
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
