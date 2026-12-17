import { describe, expect, test } from 'bun:test';
import { endReason, type EndState } from '../../src/lib/workspace/meetingEnd';

const MIN = 60_000;
const HOUR = 60 * MIN;

function state(over: Partial<EndState>): EndState {
  const now = over.now ?? 3 * HOUR + 1000;
  return {
    now,
    startedAt: 0,
    lastMicSound: now - 1000,
    lastCallSound: now - 1000,
    callAppActive: false,
    seenCallApp: false,
    callAppReleasedAt: null,
    calendarEnd: null,
    keptAt: null,
    maxHours: 3,
    ...over,
  };
}

describe('meeting end reasons', () => {
  test('asks once the time limit is reached', () => {
    expect(endReason(state({}))).toBe('It has been recording for 3 hours.');
  });

  test('does not ask again right after Keep recording or after the call came back', () => {
    const keptAt = 3 * HOUR + 1000;
    expect(endReason(state({ keptAt, now: keptAt + 5000 }))).toBeNull();
    expect(endReason(state({ keptAt, now: keptAt + 2 * HOUR }))).toBeNull();
    expect(endReason(state({ keptAt, now: keptAt + 3 * HOUR }))).toBe('It has been recording for 3 more hours.');
  });

  test('never asks while the call app still holds the microphone', () => {
    expect(endReason(state({ callAppActive: true, seenCallApp: true }))).toBeNull();
  });

  test('asks after 10 quiet minutes and not again until 10 fresh quiet minutes', () => {
    const now = HOUR;
    expect(endReason(state({ now, lastMicSound: now - 10 * MIN, lastCallSound: now - 11 * MIN }))).toBe(
      'Nothing has been heard for 10 minutes.',
    );
    expect(endReason(state({ now, keptAt: now - MIN, lastMicSound: now - 10 * MIN, lastCallSound: now - 11 * MIN }))).toBeNull();
  });
});
