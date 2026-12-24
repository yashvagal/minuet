import { invoke } from '@tauri-apps/api/core';
import type { CalendarEvent, CallaBooking, CallaConnection, IcalFeed } from '../types';
import { findMeetingUrl, parseIcs } from './ics';

export const CALLA_BASE_URL = 'https://calla.studiko.app';

type FetchResponse = { status: number; body: string };

export async function httpFetch(
  url: string,
  options: { method?: 'GET' | 'POST'; bearer?: string; body?: unknown; timeoutSecs?: number } = {}
): Promise<FetchResponse> {
  return invoke<FetchResponse>('assistant_fetch', {
    request: {
      url,
      method: options.method ?? 'GET',
      bearer: options.bearer ?? null,
      body: options.body === undefined ? null : JSON.stringify(options.body),
      timeout_secs: options.timeoutSecs ?? null,
    },
  });
}

function parseJson<T>(body: string): T | null {
  try {
    return JSON.parse(body) as T;
  } catch {
    return null;
  }
}

// ---------- Calla (Google calendars, signed in once through Calla) ----------

export type ConnectStart = { code: string; pollToken: string; verifyUrl: string; expiresAt: string };

export async function startCallaConnect(baseUrl = CALLA_BASE_URL): Promise<ConnectStart> {
  const response = await httpFetch(`${baseUrl}/api/minuet/connect/start`, { method: 'POST', body: {} });
  const data = parseJson<ConnectStart & { message?: string }>(response.body);
  if (response.status !== 200 || !data?.code) {
    throw new Error(data?.message ?? `Calla didn't answer (${response.status}). Try again in a minute.`);
  }
  return data;
}

export type ConnectPoll = { status: 'pending' } | { status: 'expired' } | { status: 'approved'; apiKey: string; userLabel: string };

export async function pollCallaConnect(pollToken: string, baseUrl = CALLA_BASE_URL): Promise<ConnectPoll> {
  const response = await httpFetch(`${baseUrl}/api/minuet/connect/poll?token=${encodeURIComponent(pollToken)}`);
  return parseJson<ConnectPoll>(response.body) ?? { status: 'pending' };
}

type CallaEvent = {
  id: string;
  iCalUid: string | null;
  calendarId: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string | null;
  meetingUrl: string | null;
  description: string | null;
  organizerEmail: string | null;
  attendees: { email: string; name: string | null; responseStatus: string | null; organizer: boolean; self: boolean }[];
  calla?: CallaBooking;
};

export async function fetchCallaEvents(connection: CallaConnection, pastDays: number, nextDays: number) {
  const url = `${connection.baseUrl}/api/minuet/events?pastDays=${pastDays}&nextDays=${nextDays}`;
  // Calla can take 20+ seconds to answer the first request after it restarts, so wait longer and try twice.
  let response: FetchResponse;
  try {
    response = await httpFetch(url, { bearer: connection.apiKey, timeoutSecs: 60 });
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    response = await httpFetch(url, { bearer: connection.apiKey, timeoutSecs: 60 });
  }
  if (response.status === 401) throw new Error('Calla says this connection was turned off. Connect again in Settings > Calendar.');
  const data = parseJson<{ events: CallaEvent[]; failedCalendars: number }>(response.body);
  if (response.status !== 200 || !data) throw new Error(`Calla calendar refresh failed (${response.status}).`);
  const events: CalendarEvent[] = data.events.map((event) => ({
    key: `calla:${event.iCalUid ?? event.id}:${event.start}`,
    source: 'calla',
    ...(event.calla ? { calla: event.calla } : {}),
    sourceLabel: event.calendarId,
    title: event.title,
    start: normalizeStart(event.start, event.allDay),
    end: normalizeStart(event.end, event.allDay),
    allDay: event.allDay,
    location: event.location,
    meetingUrl: event.meetingUrl ?? findMeetingUrl(event.location, event.description),
    description: event.description,
    organizerEmail: event.organizerEmail,
    attendees: event.attendees.map((a) => ({
      email: a.email.toLowerCase(),
      name: a.name,
      organizer: a.organizer,
      self: a.self,
      responseStatus: a.responseStatus,
    })),
  }));
  return { events, failed: data.failedCalendars };
}

/** All-day dates from Google arrive without a zone; read them as local midnight. */
function normalizeStart(value: string, allDay: boolean): string {
  if (!allDay) return new Date(value).toISOString();
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toISOString() : value;
}

// ---------- iCal links (Google, Outlook, iCloud) ----------

export function detectProvider(url: string): IcalFeed['provider'] {
  if (/calendar\.google\.com/i.test(url)) return 'google';
  if (/outlook\.(office365|live)\.com|office\.com/i.test(url)) return 'outlook';
  if (/icloud\.com/i.test(url)) return 'icloud';
  return 'other';
}

export function normalizeFeedUrl(raw: string): string {
  return raw.trim().replace(/^webcals?:\/\//i, 'https://');
}

export async function fetchIcalEvents(feed: IcalFeed, windowStart: Date, windowEnd: Date, selfEmails: string[]) {
  const response = await httpFetch(feed.url);
  if (response.status !== 200 || !response.body.includes('BEGIN:VCALENDAR')) {
    throw new Error(`${feed.label}: the link didn't return a calendar (${response.status}). Check that you copied the private iCal address.`);
  }
  const self = new Set(selfEmails.map((e) => e.toLowerCase()));
  return parseIcs(response.body, windowStart, windowEnd)
    .filter((event) => !event.attendees.some((a) => self.has(a.email) && a.responseStatus === 'declined'))
    .map<CalendarEvent>((event) => ({
      key: `ical:${feed.id}:${event.uid}:${event.start.toISOString()}`,
      source: 'ical',
      sourceLabel: feed.label,
      title: event.title,
      start: event.start.toISOString(),
      end: event.end.toISOString(),
      allDay: event.allDay,
      location: event.location,
      meetingUrl: findMeetingUrl(event.url, event.location, event.description),
      description: event.description,
      organizerEmail: event.organizerEmail,
      attendees: event.attendees.map((a) => ({ ...a, self: self.has(a.email) })),
    }));
}

const CALLA_NOTES_MAX = 4000;

/** Calla keeps up to 4,000 characters of notes; longer notes are cut at a line break and say so. */
export function fitForCalla(summary: string): string {
  const text = summary.trim();
  if (text.length <= CALLA_NOTES_MAX) return text;
  const note = '\n\n[Cut to fit Calla. The full notes are in Minuet.]';
  const room = text.slice(0, CALLA_NOTES_MAX - note.length);
  const lineBreak = room.lastIndexOf('\n');
  return (lineBreak > room.length * 0.6 ? room.slice(0, lineBreak) : room).trimEnd() + note;
}

/** Puts the meeting summary on the Calla booking, so the host sees it there too. */
export async function sendNotesToCalla(connection: CallaConnection, bookingUid: string, summary: string): Promise<void> {
  const response = await httpFetch(`${connection.baseUrl}/api/minuet/notes`, {
    method: 'POST',
    bearer: connection.apiKey,
    body: { bookingUid, summary: fitForCalla(summary) },
    timeoutSecs: 60,
  });
  if (response.status === 401) throw new Error('Calla says this connection was turned off. Connect again in Settings > Calendar.');
  if (response.status === 404) throw new Error("Calla couldn't find that booking. It may have been cancelled.");
  if (response.status !== 200) throw new Error(`Calla didn't take the notes (${response.status}). Try again in a minute.`);
}
