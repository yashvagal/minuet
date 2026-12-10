import { invoke } from '@tauri-apps/api/core';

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

// ---------- Stopped by mistake: keep recording into the same meeting ----------

const STOPPED_KEY = 'minuetJustStopped';
const KEEP_AFTER_SAVE_KEY = 'minuetKeepRecordingAfterSave';
/** How long after a stop Minuet offers to keep recording. */
export const JUST_STOPPED_MS = 20 * 60 * 1000;
/** Fired when the "just stopped" meeting changes, so banners can show or hide. */
export const JUST_STOPPED_EVENT = 'minuet-just-stopped';

export type JustStopped = { id: string; title: string; at: number };

export function noteJustStopped(id: string, title: string, at = Date.now()) {
  try {
    localStorage.setItem(STOPPED_KEY, JSON.stringify({ id, title, at } satisfies JustStopped));
  } catch {
    // Without storage the meeting page's Resume button still works.
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(JUST_STOPPED_EVENT));
}

export function justStopped(now = Date.now()): JustStopped | null {
  try {
    const value = JSON.parse(localStorage.getItem(STOPPED_KEY) || 'null') as JustStopped | null;
    if (!value?.id || now - value.at > JUST_STOPPED_MS || now < value.at - 60_000) return null;
    return value;
  } catch {
    return null;
  }
}

export function clearJustStopped() {
  try {
    localStorage.removeItem(STOPPED_KEY);
  } catch {
    // nothing to clear
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(JUST_STOPPED_EVENT));
}

/** Pressed while the stopped recording is still being saved: record again as soon as it's saved. */
export function requestKeepRecordingAfterSave() {
  try {
    sessionStorage.setItem(KEEP_AFTER_SAVE_KEY, String(Date.now()));
  } catch {
    // the banner on the meeting page offers it again once saved
  }
}

export function takeKeepRecordingAfterSave(now = Date.now()): boolean {
  try {
    const at = Number(sessionStorage.getItem(KEEP_AFTER_SAVE_KEY) || 0);
    sessionStorage.removeItem(KEEP_AFTER_SAVE_KEY);
    return at > 0 && now - at < 20 * 60 * 1000;
  } catch {
    return false;
  }
}

/**
 * Record again and add it to the end of a saved meeting (the meeting page asks before rewriting its notes). Starts right away on Home,
 * or goes to Home and starts there.
 */
export function keepRecordingInto(id: string, title: string, navigate: (path: string) => void) {
  setResumeTarget(id, title);
  clearJustStopped();
  if (typeof window !== 'undefined' && window.location.pathname === '/') {
    window.dispatchEvent(new CustomEvent('start-recording-from-sidebar'));
    return;
  }
  try {
    sessionStorage.setItem('autoStartRecording', 'true');
  } catch {
    // without sessionStorage the user presses record on Home themselves; the target is still set
  }
  navigate('/');
}

/** Stop the recording from any page, the same way the tray does; the recording is saved wherever the user is. */
export async function stopRecordingAnywhere(): Promise<void> {
  await invoke('recorder_stop');
}
