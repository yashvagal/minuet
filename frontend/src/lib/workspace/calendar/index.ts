'use client';

import { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { CalendarEvent, MeetingLink } from '../types';
import { readWorkspace, updateWorkspace, useWorkspace, writeWorkspace } from '../store';
import { fetchCallaEvents, fetchIcalEvents } from './sources';
import { isHold } from './holds';
import { autoNameSpeakers } from '../speakerNames';
import { learnNamesFromInvite, meetingBoostTerms } from '../names';
import { listMeetings, titleTerms } from '../ai';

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
  void learnNamesFromInvite(link);
  void autoNameSpeakers(match.id, link);
}

/** Calendar events with other people on them (not holds, focus blocks or all-day reminders). */
function meetingEvents(): CalendarEvent[] {
  return readWorkspace('calendarCache').events.filter((e) => !e.allDay && !isHold(e) && e.attendees.some((a) => !a.self));
}

/** The calendar event a recording that started at `startedAt` belongs to: it overlaps, closest start wins. */
export function eventAt(startedAt: number, events: CalendarEvent[] = meetingEvents()): CalendarEvent | null {
  let best: CalendarEvent | null = null;
  let bestGap = Infinity;
  for (const event of events) {
    const start = new Date(event.start).getTime();
    const end = new Date(event.end).getTime();
    if (startedAt < start - 15 * 60_000 || startedAt > end) continue;
    const gap = Math.abs(startedAt - start);
    if (gap < bestGap) {
      best = event;
      bestGap = gap;
    }
  }
  return best;
}

/** The invite a meeting has or will get: its link, the event it was started from, or the event it overlaps. */
export function inviteFor(meeting: { id: string; title: string; started_at: string }): MeetingLink | null {
  const linked = readWorkspace('meetingLinks')[meeting.id];
  if (linked) return linked;
  const started = new Date(meeting.started_at).getTime();
  const pending = readWorkspace('pendingEvent');
  if (pending && pending.title.trim() === meeting.title.trim() && started >= new Date(pending.startedAt).getTime() - 5 * 60_000) {
    const { startedAt: _ignored, ...link } = pending;
    return link;
  }
  const event = eventAt(started);
  return event ? linkFromEvent(event) : null;
}

/**
 * Meetings recorded without starting them from the calendar: link each to the event it overlaps, once
 * (so a link the user removes stays removed). Attendees then feed names, speakers, People and briefs.
 */
export async function autoLinkMeetings(meetings: { id: string; title: string; started_at: string }[]): Promise<void> {
  const links = readWorkspace('meetingLinks');
  const tried = new Set(readWorkspace('autoLinkTried'));
  const pending = readWorkspace('pendingEvent');
  const fetchedAt = new Date(readWorkspace('calendarCache').fetchedAt ?? 0).getTime();
  const events = meetingEvents();
  const cutoff = Date.now() - 2 * 86_400_000;
  const done: string[] = [];
  for (const meeting of meetings) {
    const started = new Date(meeting.started_at).getTime();
    if (started < cutoff || links[meeting.id] || tried.has(meeting.id)) continue;
    // A meeting started from the calendar is claimPendingEvent's to link.
    if (pending && started >= new Date(pending.startedAt).getTime() - 5 * 60_000) continue;
    const event = eventAt(started, events);
    if (!event) {
      // Give up only once the calendar was read well after the meeting began.
      if (fetchedAt > started + 60 * 60_000) done.push(meeting.id);
      continue;
    }
    done.push(meeting.id);
    const link = linkFromEvent(event);
    await updateWorkspace('meetingLinks', (all) => ({ ...all, [meeting.id]: link }));
    void learnNamesFromInvite(link);
    void autoNameSpeakers(meeting.id, link);
  }
  if (done.length) await updateWorkspace('autoLinkTried', (ids) => [...ids.slice(-300), ...done]);
}

/** How many voices to allow for an invite: the other people on it, plus one for someone uninvited. */
export function voicesFor(link: MeetingLink | null): { live: number; tidy: number } | null {
  const others = (link?.attendees ?? []).filter((a) => !a.self).length;
  if (!others) return null;
  return others === 1 ? { live: 2, tidy: 1 } : { live: others + 1, tidy: others + 1 };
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

/** A recording just started: cap its voices to the people on the invite it belongs to, when there is one. */
export async function expectVoicesNow(): Promise<void> {
  // Speaker names from Zoom, Teams or Meet's own labels (Windows), whether or not the call is on the calendar.
  void invoke('meeting_speakers_start').catch(() => undefined);
  const pending = readWorkspace('pendingEvent');
  let link: MeetingLink | null = null;
  if (pending && Date.now() - new Date(pending.startedAt).getTime() < 10 * 60_000) {
    const { startedAt: _ignored, ...rest } = pending;
    link = rest;
  } else {
    const event = eventAt(Date.now());
    link = event ? linkFromEvent(event) : null;
  }
  // The speech model leans toward these names while it transcribes this call (always sent, so the last
  // call's names don't carry over).
  const profile = readWorkspace('profile');
  const terms = meetingBoostTerms(link, {
    titleWords: link ? titleTerms(link.title) : [],
    myName: profile.name || link?.attendees.find((a) => a.self)?.name || '',
    company: profile.company,
  });
  void invoke('transcription_set_meeting_terms', { terms }).catch(() => undefined);
  const voices = voicesFor(link);
  if (!voices) return;
  await invoke('speaker_expect_voices', { count: voices.live }).catch(() => undefined);
}

/**
 * Right after a recording is saved, before its notes are written: fold voices that are really one person
 * into one speaker, using the invite's head count when there is one.
 */
export async function tidyVoicesAfterRecording(meetingId: string): Promise<void> {
  try {
    const meeting = (await listMeetings()).find((m) => m.id === meetingId);
    const voices = voicesFor(meeting ? inviteFor(meeting) : null);
    const changed = await invoke<number>('speaker_tidy_voices', { meetingId, expected: voices?.tidy ?? null });
    if (changed) console.log(`Speakers tidied: ${changed} labels folded or renumbered`);
    const named = await invoke<number>('meeting_speakers_apply', { meetingId }).catch(() => 0);
    if (named) console.log(`Speakers named from the call app: ${named} lines`);
  } catch (error) {
    console.warn('Could not tidy speakers', error);
  }
}
