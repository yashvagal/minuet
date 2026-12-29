import { describe, expect, it } from 'bun:test';
import { isHold, wantsNotesPrompt } from '../../src/lib/workspace/calendar/holds';

const other = { email: 'josh@acme.com', name: 'Josh', responseStatus: 'accepted', self: false };
const me = { email: 'yash@studiko.app', name: 'Yash', responseStatus: 'accepted', self: true };
const event = (title: string, extra: Record<string, unknown> = {}) => ({
  title,
  allDay: false,
  meetingUrl: null as string | null,
  attendees: [me, other],
  ...extra,
});

describe('calendar holds', () => {
  it('spots the usual hold titles', () => {
    for (const t of ['HOLD - Josh intro', 'VA hold: investor call', 'Hold for Steve', 'Placeholder', 'Tentative: board prep', 'Blocked', 'Focus time', 'OOO', 'Do not book', 'Busy']) {
      expect(isHold({ title: t })).toBe(true);
    }
  });

  it('leaves real meetings alone, even with hold-like words inside other words', () => {
    for (const t of ['Stakeholder review', 'Blockchain demo', 'Weekly sync with Josh', 'Household budget call', 'Busyness check-in']) {
      expect(isHold({ title: t })).toBe(false);
    }
  });

  it('prompts for meetings with people or a call link, not for holds or solo blocks', () => {
    expect(wantsNotesPrompt(event('Weekly sync with Josh'))).toBe(true);
    expect(wantsNotesPrompt(event('Design review', { attendees: [me], meetingUrl: 'https://meet.google.com/abc-defg-hij' }))).toBe(true);
    expect(wantsNotesPrompt(event('HOLD - Josh intro'))).toBe(false);
    expect(wantsNotesPrompt(event('VA hold', { meetingUrl: 'https://zoom.us/j/1' }))).toBe(false);
    expect(wantsNotesPrompt(event('Gym', { attendees: [me] }))).toBe(false);
    expect(wantsNotesPrompt(event('Offsite', { allDay: true }))).toBe(false);
    expect(wantsNotesPrompt(event('Declined call', { attendees: [me, { ...other, responseStatus: 'declined' }] }))).toBe(false);
  });
});
