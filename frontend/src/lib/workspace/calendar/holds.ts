import type { CalendarEvent } from '../types';

// Blocks people (or their assistants) put on a calendar to save time, not meetings to take notes in.
// Word boundaries keep real titles like "Stakeholder review" or "Blockchain demo" out.
const HOLD_TITLE =
  /\b(holds?|on hold|placeholder|tentative|blocked|block|busy|do not book|dnb|ooo|out of office|focus time|buffer)\b/i;

/** A calendar hold or blocked time, going by its title ("HOLD - Josh intro", "VA hold", "Focus time"). */
export function isHold(event: Pick<CalendarEvent, 'title'>): boolean {
  return HOLD_TITLE.test(event.title);
}

/**
 * Whether an event is worth a "take notes?" prompt: a timed event that isn't a hold and either has a call link or
 * someone else on it who hasn't declined. Solo blocks ("Gym", "Deep work") don't get one.
 */
export function wantsNotesPrompt(event: Pick<CalendarEvent, 'title' | 'allDay' | 'meetingUrl' | 'attendees'>): boolean {
  if (event.allDay || isHold(event)) return false;
  if (event.meetingUrl) return true;
  return event.attendees.some((a) => !a.self && a.responseStatus !== 'declined');
}
