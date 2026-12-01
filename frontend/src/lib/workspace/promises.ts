// Promise keeper: the commitments from your meetings, who owes them, when they're due, reminders, what is
// open with the people you're about to meet, and follow-up drafts once something slips.

import { BASE_SYSTEM, complete } from './ai';
import { byUrgency, daysLate, directionOf, dueLabel, dueState, involves, isoDay, resolveDue, type Direction, type DueState } from './promiseLogic';
import { readWorkspace, updateWorkspace } from './store';
import type { ActionItem, Attendee, CalendarEvent } from './types';

export type PromiseView = ActionItem & { direction: Direction; state: DueState; people: Attendee[]; dueDay: string | null };

const REMIND_FROM_HOUR = 9;

function myName(): string {
  return readWorkspace('profile').name.trim();
}

function peopleFor(item: ActionItem): Attendee[] {
  return (readWorkspace('meetingLinks')[item.meetingId]?.attendees ?? []).filter((a) => !a.self);
}

/** Items saved before Promise keeper have no day yet; work it out from what was said and when. */
function dueDayFor(item: ActionItem): string | null {
  if (item.dueAt !== undefined) return item.dueAt;
  return resolveDue(item.due, new Date(item.meetingAt ?? item.createdAt));
}

export function viewOf(item: ActionItem, now = new Date()): PromiseView {
  const dueDay = dueDayFor(item);
  return {
    ...item,
    dueDay,
    direction: directionOf(item.owner, myName()),
    state: item.done ? 'none' : dueState(dueDay, now),
    people: peopleFor(item),
  };
}

export function promiseViews(items: ActionItem[], now = new Date()): PromiseView[] {
  return items.map((i) => viewOf(i, now)).sort((a, b) => byUrgency({ dueAt: a.dueDay, createdAt: a.createdAt }, { dueAt: b.dueDay, createdAt: b.createdAt }));
}

/** Open promises between you and the people on this calendar event. */
export function openWithEvent(event: CalendarEvent, now = new Date()): { mine: PromiseView[]; theirs: PromiseView[] } {
  const others = event.attendees.filter((a) => !a.self);
  const title = event.title.trim().toLowerCase();
  const links = readWorkspace('meetingLinks');
  const open = promiseViews(readWorkspace('actionItems').filter((i) => !i.done), now);
  const related = (view: PromiseView) => {
    const sameSeries = !!title && links[view.meetingId]?.title.trim().toLowerCase() === title;
    if (!others.length) return sameSeries;
    if (view.direction === 'theirs') {
      // Someone owes you: show it when that person is on this meeting.
      if (involves([], others, view.owner)) return true;
      const ownerKnown = view.people.some((p) => involves([], [p], view.owner));
      return !ownerKnown && (sameSeries || involves(view.people, others, null));
    }
    return sameSeries || involves(view.people, others, null);
  };
  const relevant = open.filter(related);
  return { mine: relevant.filter((v) => v.direction !== 'theirs'), theirs: relevant.filter((v) => v.direction === 'theirs') };
}

/** One line for the meeting card, or null when nothing is open with these people. */
export function openLineFor(event: CalendarEvent): string | null {
  const { mine, theirs } = openWithEvent(event);
  if (!mine.length && !theirs.length) return null;
  const top = mine[0] ?? theirs[0];
  const who = top.direction === 'theirs' ? `${top.owner} owes you` : 'You owe';
  const more = mine.length + theirs.length - 1;
  const line = `${who}: ${top.text}${more > 0 ? ` (+${more} more open)` : ''}`;
  return line.length > 150 ? `${line.slice(0, 147)}...` : line;
}

/**
 * Once a day from 9 AM: a reminder for promises you made that are due today or overdue. Returns what to tell
 * the user, or null when there's nothing new.
 */
export async function duePromiseReminder(now = new Date()): Promise<{ title: string; body: string } | null> {
  if (now.getHours() < REMIND_FROM_HOUR) return null;
  const today = isoDay(now);
  const due = promiseViews(readWorkspace('actionItems'), now).filter(
    (v) => !v.done && v.direction === 'mine' && (v.state === 'today' || v.state === 'overdue') && v.remindedOn !== today
  );
  if (!due.length) return null;
  const ids = new Set(due.map((v) => v.id));
  await updateWorkspace('actionItems', (items) => items.map((i) => (ids.has(i.id) ? { ...i, remindedOn: today } : i)));
  const first = due[0];
  const title = due.length === 1 ? `Promise due ${dueLabel(first.dueDay!, now)}` : `${due.length} promises due`;
  const body = due
    .slice(0, 2)
    .map((v) => `${v.text}${v.dueDay && v.state === 'overdue' ? ` (due ${dueLabel(v.dueDay, now)})` : ''}`)
    .join('\n');
  return { title, body: due.length > 2 ? `${body}\n+${due.length - 2} more in Promises` : body };
}

export async function setDone(id: string, done: boolean) {
  await updateWorkspace('actionItems', (items) =>
    items.map((i) => (i.id === id ? { ...i, done, doneAt: done ? new Date().toISOString() : null } : i))
  );
}

export async function setDueDay(id: string, dueAt: string | null) {
  await updateWorkspace('actionItems', (items) => items.map((i) => (i.id === id ? { ...i, dueAt, remindedOn: null, draft: null } : i)));
}

function parseDraft(text: string): { subject: string; body: string } {
  const clean = text.replace(/^```[a-z]*\n?|```$/g, '').trim();
  const match = clean.match(/^\s*subject:\s*(.+)\n+([\s\S]*)$/i);
  if (match) return { subject: match[1].trim(), body: match[2].trim() };
  return { subject: '', body: clean };
}

function namesOf(people: Attendee[]): string {
  return people.map((p) => p.name ?? p.email.split('@')[0]).join(', ');
}

/** Drafts a follow-up email for a promise that slipped: a kind nudge if they owe it, an update if you do. */
export async function draftFollowUp(id: string, now = new Date()): Promise<PromiseView> {
  const item = readWorkspace('actionItems').find((i) => i.id === id);
  if (!item) throw new Error('That promise no longer exists.');
  const view = viewOf(item, now);
  const me = myName() || 'me';
  const firstName = me.split(' ')[0];
  const when = new Date(item.meetingAt ?? item.createdAt).toLocaleDateString([], { month: 'long', day: 'numeric' });
  const due = view.dueDay ? ` by ${dueLabel(view.dueDay, now) === 'today' ? 'today' : new Date(`${view.dueDay}T12:00:00`).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}` : '';
  const late = view.dueDay && view.state === 'overdue' ? `${daysLate(view.dueDay, now)} day(s) late` : 'not done yet';
  const kind: 'nudge' | 'update' = view.direction === 'theirs' ? 'nudge' : 'update';
  const prompt =
    kind === 'nudge'
      ? [
          `Write a short, friendly follow-up email from ${me} to ${view.owner}.`,
          `In the meeting "${item.meetingTitle}" on ${when}, ${view.owner} said they would: ${item.text}${due}. It is now ${late}.`,
          'Ask kindly where it stands and offer help if that fits. 3-5 sentences. Do not invent details, numbers or dates.',
          `Output exactly a first line "Subject: ..." then a blank line, then the email body signed "${firstName}".`,
        ].join(' ')
      : [
          `Write a short email from ${me} to ${namesOf(view.people) || 'the people from the meeting'}.`,
          `In the meeting "${item.meetingTitle}" on ${when}, ${me} promised: ${item.text}${due}. It is now ${late}.`,
          'Say sorry briefly, say it is still coming, and write "[new date]" where the new date goes. 3-4 sentences. Do not invent details.',
          `Output exactly a first line "Subject: ..." then a blank line, then the email body signed "${firstName}".`,
        ].join(' ');
  const reply = await complete(`${BASE_SYSTEM} You write short, warm, plain emails.`, prompt);
  const draft = { kind, ...parseDraft(reply.text), at: new Date().toISOString() };
  await updateWorkspace('actionItems', (items) => items.map((i) => (i.id === id ? { ...i, draft } : i)));
  return { ...view, draft };
}

/** After meetings are handled: draft follow-ups for up to `limit` promises that went overdue. */
export async function autoDraftOverdue(limit = 2, now = new Date()): Promise<number> {
  const overdue = promiseViews(readWorkspace('actionItems'), now).filter(
    (v) => !v.done && !v.draft && v.state === 'overdue' && v.direction !== 'unclear' && (v.direction === 'theirs' || v.people.length > 0)
  );
  let made = 0;
  for (const view of overdue.slice(0, limit)) {
    try {
      await draftFollowUp(view.id, now);
      made++;
    } catch (error) {
      console.warn('Follow-up draft failed', error);
      break;
    }
  }
  return made;
}

/** A mailto: link with the draft filled in, addressed to the owner (they owe it) or the meeting's people. */
export function mailtoFor(view: PromiseView): string | null {
  if (!view.draft) return null;
  let to = view.people;
  if (view.direction === 'theirs') {
    const owner = view.people.filter((p) => involves([], [p], view.owner));
    if (owner.length) to = owner;
  }
  const params = new URLSearchParams();
  if (view.draft.subject) params.set('subject', view.draft.subject);
  params.set('body', view.draft.body);
  return `mailto:${to.map((p) => p.email).join(',')}?${params.toString().replace(/\+/g, '%20')}`;
}
