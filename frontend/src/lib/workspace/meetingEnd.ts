/**
 * When to offer to stop a recording because the meeting seems over. The main sign is the call app: while Zoom,
 * Teams, Meet or the browser still holds the microphone, the call is still on, so Minuet never asks. Sound is
 * read from the live audio, not the transcript, which can run minutes behind on a slow computer. Nothing stops
 * without the 30-second countdown card. Every reason, the time limit included, counts from the last "Keep
 * recording": a reason that stays true must not bring the card back seconds after it was dismissed.
 */

export type EndState = {
  now: number;
  startedAt: number;
  /** Wall-clock time of the last sound from you, and from the call (null: none heard yet). */
  lastMicSound: number | null;
  lastCallSound: number | null;
  /** A call app (Zoom, Teams, a browser...) holds the microphone right now; other mic users don't count. */
  callAppActive: boolean;
  /** The call app was seen on the microphone during this recording (since the last "Keep recording"). */
  seenCallApp: boolean;
  /** When it let go of the microphone (null while it still holds it, or never seen). */
  callAppReleasedAt: number | null;
  /** Scheduled end of the linked calendar meeting. */
  calendarEnd: number | null;
  /** When "Keep recording" was last pressed on the card (null: never this recording). */
  keptAt: number | null;
  maxHours: number;
};

const SEC = 1000;
const MIN = 60 * SEC;

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function endReason(s: EndState): string | null {
  if (s.now - s.startedAt < 2 * MIN) return null;

  // The call is still on.
  if (s.callAppActive) return null;

  const since = Math.max(s.startedAt, s.keptAt ?? 0);
  if (s.now - since >= s.maxHours * 60 * MIN) {
    return s.keptAt === null
      ? `It has been recording for ${s.maxHours} hours.`
      : `It has been recording for ${s.maxHours} more hours.`;
  }
  const quietCall = s.now - Math.max(since, s.lastCallSound ?? 0);
  const quietAll = s.now - Math.max(since, s.lastCallSound ?? 0, s.lastMicSound ?? 0);

  if (s.seenCallApp && s.callAppReleasedAt !== null && s.now - s.callAppReleasedAt >= 15 * SEC && quietCall >= 15 * SEC) {
    return 'Your call app stopped using the microphone.';
  }
  // Once you've said "keep recording", the calendar alone doesn't ask again.
  if (s.keptAt === null && s.calendarEnd !== null && s.now >= s.calendarEnd + 5 * MIN && quietAll >= 3 * MIN) {
    return `It was scheduled to end at ${clock(s.calendarEnd)} and it's been quiet for 3 minutes.`;
  }
  if (quietAll >= 10 * MIN) return 'Nothing has been heard for 10 minutes.';
  return null;
}
