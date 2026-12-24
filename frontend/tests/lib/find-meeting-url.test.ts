import { describe, expect, it } from 'bun:test';
import { findMeetingUrl } from '../../src/lib/workspace/calendar/ics';

describe('findMeetingUrl', () => {
  it('finds a Google Meet link', () => {
    expect(findMeetingUrl(null, 'Join: https://meet.google.com/abc-defg-hij')).toBe('https://meet.google.com/abc-defg-hij');
  });

  it('finds a Rondo guest room link', () => {
    expect(findMeetingUrl('Rondo', 'Join the call at https://rondo.studiko.app/r/K7Q2M9 before 3pm')).toBe('https://rondo.studiko.app/r/K7Q2M9');
  });

  it('finds a Rondo host room link in the location', () => {
    expect(findMeetingUrl(null, 'https://rondo.studiko.app/h/K7Q2M9', null)).toBe('https://rondo.studiko.app/h/K7Q2M9');
  });

  it('ignores the Rondo home page, so a signature link is not a call', () => {
    expect(findMeetingUrl(null, null, 'Yash\nhttps://rondo.studiko.app/')).toBeNull();
  });

  it('takes the first field that has a call link', () => {
    expect(findMeetingUrl(undefined, 'https://rondo.studiko.app/r/AAA111', 'https://zoom.us/j/123')).toBe('https://rondo.studiko.app/r/AAA111');
  });
});
