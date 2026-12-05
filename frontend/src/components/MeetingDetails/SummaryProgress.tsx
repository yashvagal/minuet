"use client";

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useRouter } from 'next/navigation';

import { duration } from './SummaryRunLine';

type Progress = {
  step: number;
  steps: number;
  parts: number;
  stage: 'part' | 'facts' | 'notes' | 'translate' | '';
  phase: 'reading' | 'writing' | '';
  done: number;
  total: number;
  seconds: number;
};

/** What the engine is doing right now, in plain words. */
export function progressLine(p: Progress): string {
  const words = Math.max(1, Math.round(p.done * 0.75));
  const pct = p.total > 0 ? Math.min(99, Math.round((p.done / p.total) * 100)) : 0;
  if (p.stage === 'part') {
    const which = p.parts > 1 ? `part ${p.step} of ${p.parts}` : 'the meeting';
    if (p.phase === 'reading') return `Reading ${which} (${pct}%)`;
    if (p.phase === 'writing') return `Noting ${which}: about ${words} words so far`;
    return `Reading ${which}`;
  }
  if (p.stage === 'facts') return `Step 1 of ${Math.max(2, p.steps)}: pulling out every fact`;
  if (p.stage === 'notes' && p.steps > 1 && !p.phase && p.parts <= 1) return `Step ${p.step} of ${p.steps}: writing the notes`;
  if (p.stage === 'translate') {
    return p.phase === 'writing' ? `Translating the notes: about ${words} words so far` : 'Translating the notes';
  }
  if (p.phase === 'reading') return p.parts > 1 ? `Putting the ${p.parts} parts together (${pct}%)` : `Reading the transcript (${pct}%)`;
  if (p.phase === 'writing') return `Writing the notes: about ${words} words so far`;
  return 'Writing the notes';
}

/** Replaces the spinner while notes are written: which step, how far along, and how long so far. */
export function SummaryProgress({ meetingId }: { meetingId: string }) {
  const [progress, setProgress] = useState<Progress | null>(null);
  const [onComputer, setOnComputer] = useState(false);
  const router = useRouter();

  useEffect(() => {
    invoke<{ provider?: string } | null>('api_get_model_config')
      .then((c) => setOnComputer(c?.provider === 'builtin-ai'))
      .catch(() => setOnComputer(false));
  }, []);

  useEffect(() => {
    let live = true;
    const read = () =>
      invoke<Progress | null>('summary_progress', { meetingId })
        .then((p) => live && setProgress(p))
        .catch(() => undefined);
    void read();
    const timer = window.setInterval(read, 1500);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [meetingId]);

  const reading = progress?.phase === 'reading' && progress.total > 0;
  const pct = reading ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : null;
  const long = (progress?.seconds ?? 0) > 120;

  return (
    <div className="flex flex-1 items-center justify-center px-6" role="status" aria-live="polite">
      <div className="w-full max-w-md text-center">
        <div className="mx-auto mb-5 h-14 w-14 animate-spin rounded-full border-[3px] border-sage border-t-moss motion-reduce:animate-none" aria-hidden />
        <p className="font-display text-3xl font-bold tracking-[-0.03em] text-ink">Writing your notes</p>
        <p className="mt-2 text-base text-gray-600">{progress ? progressLine(progress) : 'Getting started'}</p>
        {progress && progress.steps > 1 && (
          <p className="mt-1 text-xs text-gray-500">
            Step {Math.max(1, progress.step)} of {progress.steps}
          </p>
        )}
        <div className="mt-5 h-2 w-full overflow-hidden rounded-full bg-gray-100">
          {pct !== null ? (
            <div className="h-full rounded-full bg-moss transition-[width] duration-500" style={{ width: `${pct}%` }} />
          ) : (
            <div className="h-full w-1/3 animate-pulse rounded-full bg-moss/40 motion-reduce:animate-none" />
          )}
        </div>
        {progress && progress.seconds > 0 && (
          <p className="mt-3 text-xs text-gray-500 tabular-nums">{duration(progress.seconds)} so far</p>
        )}
        {long && (
          <p className="mt-3 text-xs text-gray-500">
            Long meetings can take several minutes on a laptop processor. You can keep using Minuet; the notes appear here when they&rsquo;re done.
          </p>
        )}
        {long && onComputer && (
          <button
            type="button"
            onClick={() => router.push('/settings?tab=summaryModels')}
            className="mt-3 inline-flex h-8 items-center rounded-full border border-gray-300 bg-white px-3.5 text-xs font-medium text-ink hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss"
          >
            Get notes in seconds with free cloud notes
          </button>
        )}
      </div>
    </div>
  );
}
