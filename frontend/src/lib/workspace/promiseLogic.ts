// Pure helpers for Promise keeper: when a commitment is due and who owes it. No app imports, so they can be
// tested on their own.

import type { ActionItem, Attendee } from './types';

export type Direction = 'mine' | 'theirs' | 'unclear';
export type DueState = 'overdue' | 'today' | 'soon' | 'later' | 'none';

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const ORDINAL_WORDS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17,
  eighteenth: 18, nineteenth: 19, twentieth: 20, 'twenty-first': 21, 'twenty-second': 22, 'twenty-third': 23,
  'twenty-fourth': 24, 'twenty-fifth': 25, 'twenty-sixth': 26, 'twenty-seventh': 27, 'twenty-eighth': 28,
  'twenty-ninth': 29, thirtieth: 30, 'thirty-first': 31,
};
const NUMBER_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10, couple: 2, few: 3 };

/** Local calendar day as YYYY-MM-DD. */
export function isoDay(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  next.setDate(next.getDate() + days);
  return next;
}

/** The next given weekday after the anchor (or the anchor itself when `allowToday`). */
function nextWeekday(anchor: Date, weekday: number, allowToday: boolean): Date {
  let diff = (weekday - anchor.getDay() + 7) % 7;
  if (diff === 0 && !allowToday) diff = 7;
  return addDays(anchor, diff);
}

/** A month and day said without a year: the next one on or after the anchor. */
function nextMonthDay(anchor: Date, month: number, day: number): Date | null {
  if (day < 1 || day > 31) return null;
  let candidate = new Date(anchor.getFullYear(), month, day);
  if (candidate.getMonth() !== month) return null;
  if (candidate < addDays(anchor, 0)) candidate = new Date(anchor.getFullYear() + 1, month, day);
  return candidate;
}

/**
 * Turns a due date as people say it ("Friday", "by the 10th", "end of next week", "tomorrow morning",
 * "Dec 5", "in two weeks") into a calendar day, counted from the meeting it was said in. Null when the
 * words don't name a day ("soon", "ASAP" with no date, "after the review").
 */
export function resolveDue(spoken: string | null | undefined, anchor: Date): string | null {
  if (!spoken) return null;
  const text = spoken.toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;

  const iso = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;

  if (/\b(today|tonight|end of (the )?day|eod|this afternoon|this evening)\b/.test(text)) return isoDay(anchor);
  if (/\b(day after tomorrow)\b/.test(text)) return isoDay(addDays(anchor, 2));
  if (/\btomorrow\b/.test(text)) return isoDay(addDays(anchor, 1));

  const inN = text.match(/\bin (?:the next )?(\d+|a|an|one|two|three|four|five|six|seven|ten|couple|few)(?: of)? (day|days|week|weeks|month|months)\b/);
  if (inN) {
    const n = /^\d+$/.test(inN[1]) ? Number(inN[1]) : NUMBER_WORDS[inN[1]] ?? 1;
    const unit = inN[2];
    if (unit.startsWith('day')) return isoDay(addDays(anchor, n));
    if (unit.startsWith('week')) return isoDay(addDays(anchor, n * 7));
    const d = new Date(anchor.getFullYear(), anchor.getMonth() + n, anchor.getDate());
    return isoDay(d);
  }

  // Month name + day: "Dec 5", "December 5th", "5 December", "the 5th of December".
  for (let m = 0; m < 12; m++) {
    const name = MONTHS[m];
    const short = name.slice(0, 3);
    const pattern = new RegExp(`\\b(?:${name}|${short}|${short}t)\\b(?: the)? (\\d{1,2})(?:st|nd|rd|th)?\\b|\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? (?:${name}|${short})\\b`);
    const hit = text.match(pattern);
    if (hit) {
      const day = Number(hit[1] ?? hit[2]);
      const date = nextMonthDay(anchor, m, day);
      if (date) return isoDay(date);
    }
  }

  // Numeric US date: 12/5 or 12/5/2026.
  const slash = text.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (slash) {
    const month = Number(slash[1]) - 1;
    const day = Number(slash[2]);
    if (slash[3]) {
      const year = Number(slash[3].length === 2 ? `20${slash[3]}` : slash[3]);
      const date = new Date(year, month, day);
      if (date.getMonth() === month) return isoDay(date);
    } else {
      const date = nextMonthDay(anchor, month, day);
      if (date) return isoDay(date);
    }
  }

  if (/\b(end of (the )?month|eom|month end)\b/.test(text)) {
    const next = text.includes('next month') ? 2 : 1;
    return isoDay(new Date(anchor.getFullYear(), anchor.getMonth() + next, 0));
  }
  if (/\bnext month\b/.test(text)) return isoDay(new Date(anchor.getFullYear(), anchor.getMonth() + 1, 1));

  // Weekday names: "Friday", "this Friday", "next Tuesday", "by Monday morning".
  for (let w = 0; w < 7; w++) {
    const name = WEEKDAYS[w];
    const pattern = new RegExp(`\\b(next |this |coming |by |on )?(${name}|${name.slice(0, 3)})\\b`);
    const hit = text.match(pattern);
    if (hit) {
      if (hit[1]?.trim() === 'next') {
        // "next Friday": the Friday of next week (weeks run Monday to Sunday).
        const candidate = nextWeekday(anchor, w, false);
        const sundayThisWeek = addDays(anchor, (7 - anchor.getDay()) % 7);
        return isoDay(candidate <= sundayThisWeek ? addDays(candidate, 7) : candidate);
      }
      return isoDay(nextWeekday(anchor, w, false));
    }
  }

  if (/\b(end of next week|by next week|next week)\b/.test(text)) {
    return isoDay(addDays(nextWeekday(anchor, 5, true), 7));
  }
  if (/\b(end of (the )?week|this week|eow|by the weekend|this weekend|before the weekend)\b/.test(text)) {
    return isoDay(nextWeekday(anchor, 5, true));
  }

  // "the 10th", "by the tenth": the next time that day of the month comes round.
  const ordinal = text.match(/\b(?:the |by the |on the )(\d{1,2})(?:st|nd|rd|th)\b/) ?? text.match(/\b(?:the |by the |on the )([a-z-]+)\b/);
  if (ordinal) {
    const day = /^\d+$/.test(ordinal[1]) ? Number(ordinal[1]) : ORDINAL_WORDS[ordinal[1]];
    if (day) {
      let date = new Date(anchor.getFullYear(), anchor.getMonth(), day);
      if (date.getMonth() !== anchor.getMonth() || date < addDays(anchor, 0)) date = new Date(anchor.getFullYear(), anchor.getMonth() + 1, day);
      return isoDay(date);
    }
  }
  return null;
}

function normalizeName(value: string): string {
  return value.toLowerCase().replace(/[^a-z\p{L}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

/** "Me", "I", or the user's own name means the user owes it; any other name means someone owes the user. */
export function directionOf(owner: string | null | undefined, myName: string): Direction {
  if (!owner || !owner.trim()) return 'unclear';
  const who = normalizeName(owner);
  if (/^(me|i|myself|note taker|the note taker|you)$/.test(who)) return 'mine';
  const mine = normalizeName(myName);
  if (mine) {
    const first = mine.split(' ')[0];
    if (who === mine || who === first || who.split(' ')[0] === first) return 'mine';
  }
  if (/^(we|us|both|everyone|all|team|the team)$/.test(who)) return 'unclear';
  return 'theirs';
}

export function dueState(dueAt: string | null | undefined, now: Date): DueState {
  if (!dueAt) return 'none';
  const today = isoDay(now);
  if (dueAt < today) return 'overdue';
  if (dueAt === today) return 'today';
  if (dueAt <= isoDay(addDays(now, 3))) return 'soon';
  return 'later';
}

export function daysLate(dueAt: string, now: Date): number {
  const [y, m, d] = dueAt.split('-').map(Number);
  const due = new Date(y, m - 1, d);
  return Math.round((addDays(now, 0).getTime() - due.getTime()) / 86_400_000);
}

/** "today", "tomorrow", "Fri, Dec 4", "3 days ago". */
export function dueLabel(dueAt: string, now: Date): string {
  const state = dueState(dueAt, now);
  if (state === 'today') return 'today';
  const [y, m, d] = dueAt.split('-').map(Number);
  const due = new Date(y, m - 1, d);
  if (state === 'overdue') {
    const late = daysLate(dueAt, now);
    return late === 1 ? 'yesterday' : `${late} days ago`;
  }
  if (isoDay(addDays(now, 1)) === dueAt) return 'tomorrow';
  return due.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}

/** Does this attendee list include someone the commitment is with? Matched by email, then by name. */
export function involves(people: Attendee[], others: Attendee[], owner: string | null): boolean {
  const emails = new Set(others.map((a) => a.email.toLowerCase()));
  if (people.some((p) => emails.has(p.email.toLowerCase()))) return true;
  if (!owner) return false;
  const who = normalizeName(owner).split(' ')[0];
  if (!who) return false;
  return others.some((a) => {
    const name = normalizeName(a.name ?? a.email.split('@')[0]);
    return name.split(' ')[0] === who;
  });
}

/** Sort: overdue first, then by due day, then items without a date (newest first). */
export function byUrgency(a: Pick<ActionItem, 'dueAt' | 'createdAt'>, b: Pick<ActionItem, 'dueAt' | 'createdAt'>): number {
  if (a.dueAt && b.dueAt) return a.dueAt.localeCompare(b.dueAt);
  if (a.dueAt) return -1;
  if (b.dueAt) return 1;
  return b.createdAt.localeCompare(a.createdAt);
}
