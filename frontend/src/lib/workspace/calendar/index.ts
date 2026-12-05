'use client';

import { useEffect, useMemo, useState } from 'react';
import type { CalendarEvent, MeetingLink } from '../types';
import { readWorkspace, updateWorkspace, useWorkspace, writeWorkspace } from '../store';
import { fetchCallaEvents, fetchIcalEvents } from './sources';
import { autoNameSpeakers } from '../speakerNames';

const PAST_DAYS = 1;
const NEXT_DAYS = 14;
const DAY_MS = 86_400_000;

let refreshing: Promise<void> | null = null;

/** Reloads every connected calendar into the local cache. One refresh runs at a time. */
export function refreshCalendar(): Promise<void> {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const settings = readWorkspace('calendar');
    const previous = readWorkspace('calendarCache');
    const keepPrevious = (keep: (event: CalendarEvent) => boolean) => events.push(...previous.events.filter(keep));
    const lastGood = previous.fetchedAt
      ? new Date(previous.fetchedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
      : null;
    const now = Date.now();
    const windowStart = new Date(now - PAST_DAYS * DAY_MS);
    const windowEnd = new Date(now + NEXT_DAYS * DAY_MS);
    const events: CalendarEvent[] = [];
    const errors: string[] = [];
    const selfEmails: string[] = [];

    if (settings.calla) {
      try {
        const result = await fetchCallaEvents(settings.calla, PAST_DAYS, NEXT_DAYS);
        events.push(...result.events);
        for (const event of result.events) for (const a of event.attendees) if (a.self) selfEmails.push(a.email);
        if (result.failed > 0) errors.push(`${result.failed} Google calendar(s) in Calla couldn't be read. Reconnect them in Calla.`);
      } catch (error) {
        // Keep showing the last good events instead of an empty calendar; the next refresh usually works.
        keepPrevious((event) => event.source === 'calla');
        const message = error instanceof Error ? error.message : String(error);
        errors.push(
          message.includes('turned off')
            ? message
            : `Calla was slow to answer, so this shows your calendar from ${lastGood ?? 'the last refresh'}. Minuet tries again in a few minutes.`
        );
      }
    }
    for (const feed of settings.icalFeeds) {
      try {
        events.push(...(await fetchIcalEvents(feed, windowStart, windowEnd, selfEmails)));
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }

    await writeWorkspace('calendarCache', {
      events: dedupe(events).sort((a, b) => a.start.localeCompare(b.start)),
      fetchedAt: new Date().toISOString(),
      errors,
    });
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** The same meeting on two calendars (or in Calla and an iCal link) shows once. */
function dedupe(events: CalendarEvent[]): CalendarEvent[] {
  const seen = new Map<string, CalendarEvent>();
  for (const event of events) {
    const key = `${event.title.trim().toLowerCase()}|${event.start}`;
    const existing = seen.get(key);
    if (!existing || event.attendees.length > existing.attendees.length) seen.set(key, event);
  }
  return Array.from(seen.values());
}

export function hasCalendar(): boolean {
  const settings = readWorkspace('calendar');
  return !!settings.calla || settings.icalFeeds.length > 0;
}

export function useCalendar() {
  const [settings] = useWorkspace('calendar');
  const [cache] = useWorkspace('calendarCache');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const connected = !!settings.calla || settings.icalFeeds.length > 0;
  const upcoming = useMemo(
    () => cache.events.filter((e) => !e.allDay && new Date(e.end).getTime() > now),
    [cache.events, now]
  );
  const current = upcoming.find((e) => new Date(e.start).getTime() <= now + 2 * 60_000) ?? null;
  return { settings, cache, connected, upcoming, current, now };
}

export function linkFromEvent(event: CalendarEvent): MeetingLink {
  return {
    eventKey: event.key,
    title: event.title,
    start: event.start,
    end: event.end,
    attendees: event.attendees,
    meetingUrl: event.meetingUrl,
    ...(event.calla ? { calla: event.calla } : {}),
  };
}

/**
 * Starting notes from a calendar event: the next recording takes the event's title, and when its
 * meeting is saved Minuet links the two (attendees feed People, briefs and follow-ups).
 */
export async function prepareRecordingFor(event: CalendarEvent): Promise<void> {
  await writeWorkspace('pendingEvent', { ...linkFromEvent(event), startedAt: new Date().toISOString() });
  try {
    sessionStorage.setItem('minuetNextMeetingTitle', event.title);
  } catch {
    // sessionStorage can be unavailable; the meeting just keeps its default title
  }
}

/** Called with the meeting list; links the newest meeting that matches the pending event's title. */
export async function claimPendingEvent(meetings: { id: string; title: string; started_at: string }[]): Promise<void> {
  const pending = readWorkspace('pendingEvent');
  if (!pending) return;
  const startedAt = new Date(pending.startedAt).getTime();
  if (Date.now() - startedAt > 12 * 3_600_000) {
    await writeWorkspace('pendingEvent', null);
    return;
  }
  const match = meetings.find(
    (m) => m.title.trim() === pending.title.trim() && new Date(m.started_at).getTime() >= startedAt - 5 * 60_000
  );
  if (!match) return;
  const { startedAt: _ignored, ...link } = pending;
  await updateWorkspace('meetingLinks', (links) => ({ ...links, [match.id]: link }));
  await writeWorkspace('pendingEvent', null);
  void autoNameSpeakers(match.id, link);
}

export function formatTimeRange(event: { start: string; end: string; allDay?: boolean }): string {
  if (event.allDay) return 'All day';
  const options: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };
  return `${new Date(event.start).toLocaleTimeString([], options)} - ${new Date(event.end).toLocaleTimeString([], options)}`;
}

export function dayLabel(iso: string, now = Date.now()): string {
  const date = new Date(iso);
  const today = new Date(now);
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((startOf(date) - startOf(today)) / DAY_MS);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  return date.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
}
