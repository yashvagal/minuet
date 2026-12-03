'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { invoke } from '@tauri-apps/api/core';
import { ChevronLeft, ChevronRight, Copy, Loader2, X } from 'lucide-react';
import { toast } from 'sonner';
import { PageShell } from '@/components/workspace/PageShell';
import { dismissConflict } from '@/lib/workspace/decisions';
import { useWorkspace } from '@/lib/workspace/store';
import { type CoachStats, type WeekCoach, weekCoach, weekFocus } from '@/lib/workspace/coach';

type MeetingStats = {
  id: string;
  title: string;
  started_at: string;
  minutes: number;
  my_talk_secs: number;
  their_talk_secs: number;
  speakers: number;
  decisions: number;
  next_steps: number;
  could_be_async: string | null;
  coach: CoachStats;
};

type WeekReport = { from: string; to: string; meetings: MeetingStats[]; total_minutes: number; my_talk_share: number | null };

const DAY_MS = 86_400_000;

/** Monday 00:00 local of the week `offset` weeks from this one. */
function weekStart(offset: number): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  const sinceMonday = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - sinceMonday + offset * 7);
  return d;
}

function hours(minutes: number): string {
  if (minutes < 60) return `${Math.round(minutes)} min`;
  const h = minutes / 60;
  return `${h.toFixed(h < 10 ? 1 : 0).replace(/\.0$/, '')} h`;
}

function rangeLabel(start: Date): string {
  const end = new Date(start.getTime() + 6 * DAY_MS);
  const opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
  return `${start.toLocaleDateString([], opts)} - ${end.toLocaleDateString([], opts)}`;
}

function share(m: MeetingStats): number | null {
  const total = m.my_talk_secs + m.their_talk_secs;
  return total > 0 ? m.my_talk_secs / total : null;
}

function headline(r: WeekReport): string {
  const n = r.meetings.length;
  if (n === 0) return 'No meetings recorded this week.';
  const talk = r.my_talk_share !== null ? `, and you did ${Math.round(r.my_talk_share * 100)}% of the talking` : '';
  return `${hours(r.total_minutes)} in ${n} meeting${n === 1 ? '' : 's'}${talk}.`;
}

function asText(r: WeekReport, label: string): string {
  const lines = [`Meetings, ${label}: ${headline(r)}`];
  const flagged = r.meetings.filter((m) => m.could_be_async);
  if (flagged.length) {
    lines.push('', 'Could have been async:');
    for (const m of flagged) lines.push(`- ${m.title} (${hours(m.minutes)}): ${m.could_be_async}`);
  }
  return lines.join('\n');
}

function TalkBar({ value }: { value: number | null }) {
  if (value === null) return <span className="text-xs text-gray-500">No talk data</span>;
  const pct = Math.round(value * 100);
  return (
    <div className="flex items-center gap-2" title={`You: ${pct}% of the talking`}>
      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-sage" aria-hidden>
        <div className="h-full rounded-full bg-moss" style={{ width: `${pct}%` }} />
      </div>
      <span className="w-16 text-xs tabular-nums text-gray-600">You {pct}%</span>
    </div>
  );
}

function CoachSection({ now, before }: { now: WeekCoach | null; before: WeekCoach | null }) {
  if (!now) return null;
  const focus = weekFocus(now);
  const rows: { label: string; value: string; was: string | null; better: boolean | null }[] = [
    {
      label: 'Your share of the talking, per call',
      value: now.share !== null ? `${Math.round(now.share * 100)}%` : '-',
      was: before?.share != null ? `${Math.round(before.share * 100)}%` : null,
      better: null,
    },
    { label: 'Longest stretch talking', value: hours(now.monologue / 60), was: before ? hours(before.monologue / 60) : null, better: before ? now.monologue <= before.monologue : null },
    { label: 'Questions per call', value: now.questions.toFixed(1), was: before ? before.questions.toFixed(1) : null, better: before ? now.questions >= before.questions : null },
    { label: 'Times you cut in per call', value: now.interruptions.toFixed(1), was: before ? before.interruptions.toFixed(1) : null, better: before ? now.interruptions <= before.interruptions : null },
    { label: 'Filler words per minute', value: now.fillers.toFixed(1), was: before ? before.fillers.toFixed(1) : null, better: before ? now.fillers <= before.fillers : null },
  ];
  return (
    <section>
      <h2 className="mb-3 text-sm font-medium text-ink">How you came across</h2>
      <div className="rounded-xl border border-gray-200 bg-white">
        {focus && <p className="border-b border-gray-100 bg-sage px-4 py-3 text-sm text-ink rounded-t-xl">Focus this week: {focus}</p>}
        <dl className="divide-y divide-gray-100">
          {rows.map((r) => (
            <div key={r.label} className="flex items-center justify-between gap-4 px-4 py-2.5">
              <dt className="text-sm text-gray-700">{r.label}</dt>
              <dd className="text-sm tabular-nums text-ink">
                {r.value}
                {r.was !== null && r.was !== r.value && (
                  <span className={`ml-2 text-xs ${r.better === null ? 'text-gray-500' : r.better ? 'text-moss' : 'text-gray-500'}`}>last week {r.was}</span>
                )}
              </dd>
            </div>
          ))}
        </dl>
        <p className="px-4 pb-3 text-xs text-gray-500">Averaged over {now.meetings} call{now.meetings === 1 ? '' : 's'} with your voice in them. Each meeting&apos;s scorecard is under its Agents tab.</p>
      </div>
    </section>
  );
}

export default function ReportPage() {
  const router = useRouter();
  const [offset, setOffset] = useState(0);
  const [report, setReport] = useState<WeekReport | null>(null);
  const [previous, setPrevious] = useState<WeekReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflictList] = useWorkspace('decisionConflicts');
  const conflicts = conflictList.filter((c) => !c.dismissed);
  const start = useMemo(() => weekStart(offset), [offset]);
  const label = offset === 0 ? 'this week' : offset === -1 ? 'last week' : rangeLabel(start);

  const load = useCallback(async () => {
    setReport(null);
    setError(null);
    try {
      const end = new Date(start.getTime() + 7 * DAY_MS);
      const before = new Date(start.getTime() - 7 * DAY_MS);
      const [now, last] = await Promise.all([
        invoke<WeekReport>('report_week', { from: start.toISOString(), to: end.toISOString() }),
        invoke<WeekReport>('report_week', { from: before.toISOString(), to: start.toISOString() }).catch(() => null),
      ]);
      setReport(now);
      setPrevious(last);
    } catch (e) {
      setError(typeof e === 'string' ? e : "Couldn't build the report.");
    }
  }, [start]);

  useEffect(() => {
    void load();
  }, [load]);

  const days = useMemo(() => {
    const totals = Array.from({ length: 7 }, (_, i) => ({ date: new Date(start.getTime() + i * DAY_MS), minutes: 0 }));
    for (const m of report?.meetings ?? []) {
      const i = Math.floor((new Date(m.started_at).getTime() - start.getTime()) / DAY_MS);
      if (i >= 0 && i < 7) totals[i].minutes += m.minutes;
    }
    return totals;
  }, [report, start]);
  const busiest = Math.max(60, ...days.map((d) => d.minutes));
  const flagged = report?.meetings.filter((m) => m.could_be_async) ?? [];

  return (
    <PageShell
      title="Week report"
      description="Where your meeting time went, how much of it you spent talking, and which meetings could have been an email or a recorded update. Worked out on this computer from your recordings."
      actions={
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" onClick={() => setOffset((o) => o - 1)} aria-label="Previous week" className="rounded-md p-2 text-gray-700 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-moss">
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="min-w-28 text-center text-sm text-gray-700">{label === 'this week' ? 'This week' : label === 'last week' ? 'Last week' : label}</span>
          <button type="button" onClick={() => setOffset((o) => Math.min(0, o + 1))} disabled={offset === 0} aria-label="Next week" className="rounded-md p-2 text-gray-700 hover:bg-white disabled:opacity-30 focus:outline-none focus-visible:ring-2 focus-visible:ring-moss">
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      }
    >
      {error && <p className="rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm text-red-700">{error}</p>}
      {!report && !error && (
        <p className="flex items-center gap-2 text-sm text-gray-600"><Loader2 className="h-4 w-4 animate-spin" /> Adding up your week</p>
      )}
      {report && (
        <div className="space-y-8">
          <div className="flex items-start justify-between gap-4">
            <p className="font-display text-2xl leading-snug tracking-[-0.02em] text-ink">{headline(report)}</p>
            {report.meetings.length > 0 && (
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(asText(report, label));
                  toast.success('Report copied');
                }}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-gray-200 bg-white px-3 py-1.5 text-sm text-gray-800 hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-moss"
              >
                <Copy className="h-3.5 w-3.5" /> Copy
              </button>
            )}
          </div>

          <section aria-label="Meeting time by day" className="rounded-xl border border-gray-200 bg-white p-5">
            <div className="grid grid-cols-7 gap-3">
              {days.map((d) => (
                <div key={d.date.toISOString()} className="flex flex-col items-center gap-2">
                  <div className="flex h-24 w-full items-end justify-center">
                    <div
                      className={`w-full max-w-10 rounded-t-md ${d.minutes ? 'bg-moss' : 'bg-gray-100'}`}
                      style={{ height: `${Math.max(4, (d.minutes / busiest) * 96)}px` }}
                      title={`${hours(d.minutes)} in meetings`}
                    />
                  </div>
                  <span className="text-xs text-gray-600">{d.date.toLocaleDateString([], { weekday: 'short' })}</span>
                  <span className="text-xs tabular-nums text-gray-500">{d.minutes ? hours(d.minutes) : '-'}</span>
                </div>
              ))}
            </div>
          </section>

          <CoachSection now={weekCoach(report.meetings)} before={previous ? weekCoach(previous.meetings) : null} />

          {conflicts.length > 0 && (
            <section>
              <h2 className="mb-3 text-sm font-medium text-ink">Decisions that changed</h2>
              <ul className="divide-y divide-gray-100 rounded-xl border border-honey bg-white">
                {conflicts.map((c) => (
                  <li key={c.id} className="flex items-start gap-3 px-4 py-3">
                    <button type="button" onClick={() => router.push(`/meeting-details?id=${c.meetingId}`)} className="min-w-0 flex-1 text-left focus:outline-none focus-visible:underline">
                      <p className="text-sm font-medium text-ink">{c.why}</p>
                      <p className="mt-1 text-sm text-gray-700">Now: {c.decision} <span className="text-gray-500">({c.meetingTitle})</span></p>
                      <p className="text-sm text-gray-700">Before: {c.earlier.decision} <span className="text-gray-500">({c.earlier.title}, {new Date(c.earlier.at).toLocaleDateString([], { month: 'short', day: 'numeric' })})</span></p>
                    </button>
                    <button type="button" onClick={() => void dismissConflict(c.id)} aria-label="Dismiss" title="Dismiss" className="shrink-0 rounded-md p-1.5 text-gray-500 hover:bg-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-moss">
                      <X className="h-4 w-4" />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {flagged.length > 0 && (
            <section>
              <h2 className="mb-3 text-sm font-medium text-ink">Could have been async</h2>
              <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
                {flagged.map((m) => (
                  <li key={m.id}>
                    <button type="button" onClick={() => router.push(`/meeting-details?id=${m.id}`)} className="w-full px-4 py-3 text-left hover:bg-gray-50 focus:outline-none focus-visible:bg-gray-50">
                      <p className="text-sm text-ink">{m.title} <span className="text-gray-500">· {hours(m.minutes)}</span></p>
                      <p className="mt-0.5 text-sm text-gray-600">{m.could_be_async}</p>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {report.meetings.length > 0 && (
            <section>
              <h2 className="mb-3 text-sm font-medium text-ink">Every meeting</h2>
              <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
                {report.meetings.map((m) => (
                  <li key={m.id}>
                    <button type="button" onClick={() => router.push(`/meeting-details?id=${m.id}`)} className="flex w-full items-center gap-4 px-4 py-3 text-left hover:bg-gray-50 focus:outline-none focus-visible:bg-gray-50">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm text-ink">{m.title}</p>
                        <p className="text-xs text-gray-500">
                          {new Date(m.started_at).toLocaleDateString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })} · {hours(m.minutes)}
                          {m.decisions + m.next_steps > 0 && ` · ${m.decisions} decision${m.decisions === 1 ? '' : 's'}, ${m.next_steps} next step${m.next_steps === 1 ? '' : 's'}`}
                        </p>
                      </div>
                      <TalkBar value={share(m)} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </PageShell>
  );
}
