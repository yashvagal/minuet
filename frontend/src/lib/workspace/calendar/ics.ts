/**
 * A small iCalendar (RFC 5545) reader for the private "iCal" links Google Calendar, Outlook and iCloud
 * give out. Covers what meeting calendars actually use: VEVENT, all-day and timed events, TZID times,
 * daily/weekly/monthly repeats with INTERVAL, COUNT, UNTIL, BYDAY and EXDATE, and moved instances
 * (RECURRENCE-ID). Anything stranger is shown once at its first time rather than dropped.
 */
import type { Attendee } from '../types';

export type IcsEvent = {
  uid: string;
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
  location: string | null;
  description: string | null;
  url: string | null;
  organizerEmail: string | null;
  attendees: Attendee[];
  status: string | null;
};

type Prop = { name: string; params: Record<string, string>; value: string };

function unfold(text: string): string[] {
  return text.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
}

function parseLine(line: string): Prop | null {
  let inQuotes = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ':' && !inQuotes) {
      colon = i;
      break;
    }
  }
  if (colon < 0) return null;
  const head = line.slice(0, colon).split(';');
  const params: Record<string, string> = {};
  for (const part of head.slice(1)) {
    const eq = part.indexOf('=');
    if (eq > 0) params[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name: head[0].toUpperCase(), params, value: line.slice(colon + 1) };
}

function unescapeText(value: string): string {
  return value.replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
}

const WINDOWS_ZONES: Record<string, string> = {
  'Eastern Standard Time': 'America/New_York',
  'Central Standard Time': 'America/Chicago',
  'Mountain Standard Time': 'America/Denver',
  'Pacific Standard Time': 'America/Los_Angeles',
  'GMT Standard Time': 'Europe/London',
  'W. Europe Standard Time': 'Europe/Berlin',
  'Romance Standard Time': 'Europe/Paris',
  'India Standard Time': 'Asia/Kolkata',
  'China Standard Time': 'Asia/Shanghai',
  'Tokyo Standard Time': 'Asia/Tokyo',
  'AUS Eastern Standard Time': 'Australia/Sydney',
  UTC: 'UTC',
};

function zoneOffsetMinutes(timeZone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return (asUtc - at.getTime()) / 60000;
}

/** Wall-clock time in a named zone to a real instant (two passes settle daylight-saving edges). */
export function zonedToDate(y: number, mo: number, d: number, h: number, mi: number, s: number, zone: string): Date {
  const tz = WINDOWS_ZONES[zone] ?? zone;
  const guess = Date.UTC(y, mo, d, h, mi, s);
  try {
    let instant = guess - zoneOffsetMinutes(tz, new Date(guess)) * 60000;
    instant = guess - zoneOffsetMinutes(tz, new Date(instant)) * 60000;
    return new Date(instant);
  } catch {
    return new Date(y, mo, d, h, mi, s);
  }
}

function parseDate(prop: Prop): { date: Date; allDay: boolean } | null {
  const v = prop.value.trim();
  const m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
  if (!m[4] || prop.params.VALUE === 'DATE') return { date: new Date(y, mo, d), allDay: true };
  const [h, mi, s] = [Number(m[4]), Number(m[5]), Number(m[6])];
  if (m[7]) return { date: new Date(Date.UTC(y, mo, d, h, mi, s)), allDay: false };
  if (prop.params.TZID) return { date: zonedToDate(y, mo, d, h, mi, s, prop.params.TZID), allDay: false };
  return { date: new Date(y, mo, d, h, mi, s), allDay: false };
}

function parseDuration(value: string): number {
  const m = value.match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m) return 0;
  const ms = ((Number(m[2] ?? 0) * 7 + Number(m[3] ?? 0)) * 86400 + Number(m[4] ?? 0) * 3600 + Number(m[5] ?? 0) * 60 + Number(m[6] ?? 0)) * 1000;
  return m[1] === '-' ? -ms : ms;
}

function mailto(value: string): string {
  return value.replace(/^mailto:/i, '').trim().toLowerCase();
}

type RawEvent = {
  props: Prop[];
};

const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

function expand(
  start: Date,
  rule: string,
  windowStart: Date,
  windowEnd: Date,
  exdates: Set<number>
): Date[] {
  const parts: Record<string, string> = {};
  for (const piece of rule.split(';')) {
    const [k, v] = piece.split('=');
    if (k && v) parts[k.toUpperCase()] = v;
  }
  const freq = parts.FREQ;
  const interval = Math.max(1, Number(parts.INTERVAL ?? 1));
  const count = parts.COUNT ? Number(parts.COUNT) : Infinity;
  let until = windowEnd;
  if (parts.UNTIL) {
    const parsed = parseDate({ name: 'UNTIL', params: {}, value: parts.UNTIL });
    if (parsed) until = new Date(Math.min(parsed.date.getTime() + (parsed.allDay ? 86399999 : 0), windowEnd.getTime()));
  }
  const byDay = parts.BYDAY ? parts.BYDAY.split(',').map((d) => DAY_CODES.indexOf(d.slice(-2))).filter((d) => d >= 0) : [];
  const out: Date[] = [];
  let produced = 0;
  const push = (date: Date) => {
    produced++;
    if (date >= windowStart && date <= until && !exdates.has(date.getTime())) out.push(date);
  };
  const shift = (base: Date, days: number) => {
    const d = new Date(base);
    d.setDate(d.getDate() + days);
    return d;
  };

  if (freq === 'DAILY') {
    for (let i = 0, d = new Date(start); d <= until && produced < count && i < 5000; i++, d = shift(start, i * interval)) {
      if (byDay.length === 0 || byDay.includes(d.getDay())) push(d);
    }
  } else if (freq === 'WEEKLY') {
    const days = byDay.length ? byDay.slice().sort((a, b) => a - b) : [start.getDay()];
    const weekStart = shift(start, -start.getDay());
    for (let w = 0; produced < count && w < 2000; w++) {
      const base = shift(weekStart, w * 7 * interval);
      if (base > until) break;
      for (const day of days) {
        const d = shift(base, day);
        d.setHours(start.getHours(), start.getMinutes(), start.getSeconds(), 0);
        if (d < start) continue;
        if (d > until || produced >= count) break;
        push(d);
      }
    }
  } else if (freq === 'MONTHLY' && !parts.BYDAY) {
    for (let i = 0; produced < count && i < 600; i++) {
      const d = new Date(start);
      d.setMonth(start.getMonth() + i * interval);
      if (d.getDate() !== start.getDate()) continue;
      if (d > until) break;
      push(d);
    }
  } else if (freq === 'YEARLY') {
    for (let i = 0; produced < count && i < 50; i++) {
      const d = new Date(start);
      d.setFullYear(start.getFullYear() + i * interval);
      if (d > until) break;
      push(d);
    }
  } else if (start >= windowStart && start <= windowEnd) {
    out.push(start);
  }
  return out;
}

/** Events that overlap the window, one entry per occurrence. */
export function parseIcs(text: string, windowStart: Date, windowEnd: Date): IcsEvent[] {
  const lines = unfold(text);
  const raws: RawEvent[] = [];
  let current: RawEvent | null = null;
  let depth = 0;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      current = { props: [] };
      depth = 0;
      continue;
    }
    if (!current) continue;
    if (line.startsWith('BEGIN:')) depth++;
    else if (line === 'END:VEVENT') {
      raws.push(current);
      current = null;
    } else if (line.startsWith('END:')) depth--;
    else if (depth === 0) {
      const prop = parseLine(line);
      if (prop) current.props.push(prop);
    }
  }

  const overrides = new Map<string, RawEvent>();
  const masters: RawEvent[] = [];
  for (const raw of raws) {
    const rid = raw.props.find((p) => p.name === 'RECURRENCE-ID');
    const uid = raw.props.find((p) => p.name === 'UID')?.value ?? '';
    const ridDate = rid ? parseDate(rid) : null;
    if (ridDate) overrides.set(`${uid}|${ridDate.date.getTime()}`, raw);
    else masters.push(raw);
  }

  const events: IcsEvent[] = [];
  const build = (raw: RawEvent, start: Date, allDay: boolean, durationMs: number): IcsEvent | null => {
    const get = (name: string) => raw.props.find((p) => p.name === name);
    const status = get('STATUS')?.value.toUpperCase() ?? null;
    if (status === 'CANCELLED') return null;
    const attendees: Attendee[] = raw.props
      .filter((p) => p.name === 'ATTENDEE')
      .map((p) => ({
        email: mailto(p.value),
        name: p.params.CN ?? null,
        responseStatus: p.params.PARTSTAT ? p.params.PARTSTAT.toLowerCase() : null,
      }))
      .filter((a) => a.email.includes('@'));
    const organizer = get('ORGANIZER');
    return {
      uid: get('UID')?.value ?? `${start.getTime()}`,
      title: unescapeText(get('SUMMARY')?.value ?? '').trim() || 'Untitled meeting',
      start,
      end: new Date(start.getTime() + durationMs),
      allDay,
      location: get('LOCATION') ? unescapeText(get('LOCATION')!.value) : null,
      description: get('DESCRIPTION') ? unescapeText(get('DESCRIPTION')!.value).slice(0, 4000) : null,
      url: get('URL')?.value ?? null,
      organizerEmail: organizer ? mailto(organizer.value) : null,
      attendees,
      status,
    };
  };

  for (const raw of masters) {
    const get = (name: string) => raw.props.find((p) => p.name === name);
    const startProp = get('DTSTART');
    const parsedStart = startProp ? parseDate(startProp) : null;
    if (!parsedStart) continue;
    const endProp = get('DTEND');
    const parsedEnd = endProp ? parseDate(endProp) : null;
    const durationProp = get('DURATION');
    const durationMs = parsedEnd
      ? parsedEnd.date.getTime() - parsedStart.date.getTime()
      : durationProp
        ? parseDuration(durationProp.value)
        : parsedStart.allDay
          ? 86400000
          : 0;
    const uid = get('UID')?.value ?? '';
    const exdates = new Set<number>();
    for (const ex of raw.props.filter((p) => p.name === 'EXDATE')) {
      for (const value of ex.value.split(',')) {
        const parsed = parseDate({ ...ex, value });
        if (parsed) exdates.add(parsed.date.getTime());
      }
    }
    const rrule = get('RRULE')?.value;
    const lookBack = new Date(windowStart.getTime() - Math.max(durationMs, 0));
    const starts = rrule ? expand(parsedStart.date, rrule, lookBack, windowEnd, exdates) : [parsedStart.date];
    for (const start of starts) {
      const override = overrides.get(`${uid}|${start.getTime()}`);
      if (override) continue;
      const event = build(raw, start, parsedStart.allDay, durationMs);
      if (event && event.end > windowStart && event.start < windowEnd) events.push(event);
    }
  }

  for (const raw of Array.from(overrides.values())) {
    const startProp = raw.props.find((p) => p.name === 'DTSTART');
    const endProp = raw.props.find((p) => p.name === 'DTEND');
    const s = startProp ? parseDate(startProp) : null;
    const e = endProp ? parseDate(endProp) : null;
    if (!s) continue;
    const event = build(raw, s.date, s.allDay, e ? e.date.getTime() - s.date.getTime() : 0);
    if (event && event.end > windowStart && event.start < windowEnd) events.push(event);
  }

  return events.sort((a, b) => a.start.getTime() - b.start.getTime());
}

// Rondo counts only for room links (/r/ guest, /h/ host), not its home page in an email signature.
const MEETING_LINK = /https:\/\/[^\s"<>]*(zoom\.us|teams\.microsoft\.com|teams\.live\.com|meet\.google\.com|webex\.com|whereby\.com|around\.co|rondo\.studiko\.app\/[rh]\/)[^\s"<>]*/i;

export function findMeetingUrl(...texts: (string | null | undefined)[]): string | null {
  for (const text of texts) {
    const match = text?.match(MEETING_LINK);
    if (match) return match[0];
  }
  return null;
}
