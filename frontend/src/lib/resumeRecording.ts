/**
 * Resume on a saved meeting: start a new recording whose transcript joins that meeting when it stops, instead
 * of making a new meeting. The target is kept in sessionStorage so it survives the jump to the home page.
 */
const KEY = 'minuetResumeMeeting';
const KEEP_MS = 12 * 60 * 60 * 1000;

export type ResumeTarget = { id: string; title: string; at: number; armed?: boolean };

export function setResumeTarget(id: string, title: string) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ id, title, at: Date.now(), armed: false } satisfies ResumeTarget));
    sessionStorage.setItem('minuetNextMeetingTitle', title);
  } catch {
    // Without sessionStorage the recording is saved as a new meeting, which loses nothing.
  }
}

export function peekResumeTarget(): ResumeTarget | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(KEY) || 'null') as ResumeTarget | null;
    if (!value?.id || Date.now() - value.at > KEEP_MS) return null;
    return value;
  } catch {
    return null;
  }
}

/**
 * Called when a recording has started: a Resume pressed in the last 2 minutes now belongs to this recording.
 * Anything older is dropped, so a Resume that never started can't capture a later, unrelated recording.
 */
export function armResumeTarget() {
  const value = peekResumeTarget();
  if (value && !value.armed && Date.now() - value.at < 2 * 60_000) {
    try {
      sessionStorage.setItem(KEY, JSON.stringify({ ...value, armed: true }));
    } catch {
      // not armed: saved as a new meeting
    }
    return;
  }
  clearResumeTarget();
}

/** Called once when the recording is saved; clears the target. */
export function takeResumeTarget(): ResumeTarget | null {
  const peeked = peekResumeTarget();
  const value = peeked?.armed ? peeked : null;
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // nothing to clear
  }
  return value;
}

export function clearResumeTarget() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // nothing to clear
  }
}
