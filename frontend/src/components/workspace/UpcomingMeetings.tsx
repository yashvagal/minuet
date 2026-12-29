'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { CalendarDays, FileText, Loader2, Mic, Sparkles, Users, Video } from 'lucide-react';
import { toast } from 'sonner';
import { dayLabel, formatTimeRange, prepareRecordingFor, useCalendar } from '@/lib/workspace/calendar';
import { isHold } from '@/lib/workspace/calendar/holds';
import { runBrief } from '@/lib/workspace/agents';
import { useWorkspace } from '@/lib/workspace/store';
import type { CalendarEvent } from '@/lib/workspace/types';
import { openExternal } from './CalendarConnect';
import { Markdown } from './Markdown';

export function startNotesFor(event: CalendarEvent, router: ReturnType<typeof useRouter>) {
  prepareRecordingFor(event).then(() => {
    if (window.location.pathname === '/') {
      window.dispatchEvent(new CustomEvent('start-recording-from-sidebar'));
      return;
    }
    try {
      sessionStorage.setItem('autoStartRecording', 'true');
    } catch {
      // without sessionStorage the user presses record themselves
    }
    router.push('/');
  });
}

function attendeeLine(event: CalendarEvent) {
  const others = event.attendees.filter((a) => !a.self);
  if (!others.length) return null;
  const names = others.map((a) => a.name || a.email.split('@')[0]);
  return names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3}` : names.join(', ');
}

function EventRow({ event, now }: { event: CalendarEvent; now: number }) {
  const router = useRouter();
  const [runs] = useWorkspace('agentRuns');
  const [briefing, setBriefing] = useState(false);
  const [showBrief, setShowBrief] = useState(false);
  const brief = runs.brief?.[event.key];
  const startsIn = (new Date(event.start).getTime() - now) / 60000;
  const live = startsIn <= 2 && new Date(event.end).getTime() > now;
  const people = attendeeLine(event);

  const makeBrief = async () => {
    setBriefing(true);
    setShowBrief(true);
    try {
      await runBrief(event);
    } catch (error) {
      toast.error("Couldn't write the brief", { description: error instanceof Error ? error.message : String(error) });
    } finally {
      setBriefing(false);
    }
  };

  return (
    <li className="group rounded-lg px-3 py-2.5 hover:bg-gray-50">
      <div className="flex items-start gap-3">
        <div className="w-20 shrink-0 pt-0.5 text-xs tabular-nums text-gray-500">
          {new Date(event.start).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            {live && <span className="h-2 w-2 shrink-0 rounded-full bg-red-500" aria-label="Happening now" />}
            <p className="truncate text-sm font-medium text-gray-900">{event.title}</p>
          </div>
          <p className="mt-0.5 flex items-center gap-1 truncate text-xs text-gray-500">
            {formatTimeRange(event)}
            {people && (
              <>
                <span aria-hidden>·</span>
                <Users className="h-3 w-3 shrink-0" /> {people}
              </>
            )}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {event.meetingUrl && (
            <button onClick={() => openExternal(event.meetingUrl!)} className="rounded-md p-1.5 text-gray-500 hover:bg-white hover:text-gray-900" title="Join">
              <Video className="h-4 w-4" />
            </button>
          )}
          <button onClick={brief ? () => setShowBrief((v) => !v) : makeBrief} className="rounded-md p-1.5 text-gray-500 hover:bg-white hover:text-gray-900" title={brief ? 'Show brief' : 'Prepare a brief'}>
            {briefing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
          </button>
          <button
            onClick={() => startNotesFor(event, router)}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium ${live ? 'bg-gray-900 text-white hover:bg-gray-800' : 'border border-gray-200 bg-white text-gray-700 hover:border-gray-300'}`}
          >
            <Mic className="h-3.5 w-3.5" /> Start notes
          </button>
        </div>
      </div>
      {showBrief && (
        <div className="ml-[5.75rem] mt-2 rounded-md border border-gray-200 bg-white p-3 text-sm text-gray-700">
          {briefing && !brief ? (
            <p className="flex items-center gap-2 text-xs text-gray-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Reading your past notes with these people
            </p>
          ) : brief ? (
            <>
              <Markdown text={brief.output} />
              <button onClick={makeBrief} className="mt-2 text-xs text-gray-500 underline underline-offset-2 hover:text-gray-800">
                Refresh brief
              </button>
            </>
          ) : null}
        </div>
      )}
    </li>
  );
}

export function UpcomingMeetings({ days = 7, limit, title = 'Coming up' }: { days?: number; limit?: number; title?: string }) {
  const router = useRouter();
  const { connected, upcoming, now, cache } = useCalendar();
  const horizon = now + days * 86_400_000;
  const events = upcoming.filter((e) => !isHold(e) && new Date(e.start).getTime() < horizon).slice(0, limit);

  if (!connected) {
    return (
      <div className="rounded-xl border border-gray-200 bg-white p-5">
        <div className="flex items-start gap-3">
          <CalendarDays className="mt-0.5 h-5 w-5 text-gray-500" />
          <div className="flex-1">
            <p className="text-sm font-medium text-gray-900">Connect your calendar</p>
            <p className="mt-1 text-sm text-gray-600">See upcoming meetings here, start notes in one click, and get a nudge when a meeting begins.</p>
            <button onClick={() => router.push('/settings?tab=calendar')} className="mt-3 rounded-md bg-gray-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-800">
              Connect a calendar
            </button>
          </div>
        </div>
      </div>
    );
  }

  const groups: { label: string; items: CalendarEvent[] }[] = [];
  for (const event of events) {
    const label = dayLabel(event.start, now);
    const group = groups.find((g) => g.label === label);
    if (group) group.items.push(event);
    else groups.push({ label, items: [event] });
  }

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-2">
      <div className="flex items-center justify-between px-3 pb-1 pt-2">
        <h2 className="text-sm font-semibold text-gray-900">{title}</h2>
        {limit && (
          <button onClick={() => router.push('/calendar')} className="text-xs text-gray-500 hover:text-gray-900">
            See all
          </button>
        )}
      </div>
      {groups.length === 0 ? (
        <p className="flex items-center gap-2 px-3 py-4 text-sm text-gray-500">
          <FileText className="h-4 w-4" /> {cache.fetchedAt ? 'Nothing on your calendar for the next few days.' : 'Loading your calendar...'}
        </p>
      ) : (
        groups.map((group) => (
          <div key={group.label} className="pb-1">
            <p className="px-3 pb-1 pt-3 text-xs font-medium text-gray-500">{group.label}</p>
            <ul>
              {group.items.map((event) => (
                <EventRow key={event.key} event={event} now={now} />
              ))}
            </ul>
          </div>
        ))
      )}
    </div>
  );
}
