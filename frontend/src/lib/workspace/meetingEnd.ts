/**
 * When to offer to stop a recording because the meeting seems over. Several signs together, so a quiet
 * moment in the middle of a call doesn't end it, and nothing stops without the 30-second countdown card.
 */

export type EndState = {
  now: number;
  startedAt: number;
  /** Wall-clock time of the last line from you, and from anyone else (null: none yet). */
  lastMicSpeech: number | null;
  lastOtherSpeech: number | null;
  /** The meeting app (or browser) was seen holding the microphone during this recording. */
  seenOtherApp: boolean;
  /** When it let go of the microphone (null while it still holds it, or never seen). */
  otherAppReleasedAt: number | null;
  /** Scheduled end of the linked calendar meeting. */
  calendarEnd: number | null;
  maxHours: number;
};

const SEC = 1000;
const MIN = 60 * SEC;

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function endReason(s: EndState): string | null {
  const running = s.now - s.startedAt;
  if (running >= s.maxHours * 60 * MIN) return `It has been recording for ${s.maxHours} hours.`;
  if (running < 2 * MIN) return null;

  const lastAny = Math.max(s.startedAt, s.lastMicSpeech ?? 0, s.lastOtherSpeech ?? 0);
  const quietAll = s.now - lastAny;
  const quietOther = s.now - (s.lastOtherSpeech ?? s.startedAt);
  const calendarOver = s.calendarEnd !== null && s.now >= s.calendarEnd;

  if (s.seenOtherApp && s.otherAppReleasedAt !== null && s.now - s.otherAppReleasedAt >= 15 * SEC && quietOther >= 30 * SEC && quietAll >= 20 * SEC) {
    return 'The call app stopped using your microphone.';
  }
  if (s.lastOtherSpeech !== null && quietOther >= 2 * MIN && (calendarOver || quietAll >= 2 * MIN)) {
    return 'No one on the call has spoken for 2 minutes.';
  }
  if (s.calendarEnd !== null && s.now >= s.calendarEnd + 5 * MIN && quietAll >= 3 * MIN) {
    return `It was scheduled to end at ${clock(s.calendarEnd)} and it's been quiet since.`;
  }
  if (quietAll >= 10 * MIN) return 'No one has spoken for 10 minutes.';
  return null;
}
