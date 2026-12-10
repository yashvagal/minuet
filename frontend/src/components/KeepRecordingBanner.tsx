'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Mic, X } from 'lucide-react';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import Analytics from '@/lib/analytics';
import { clearJustStopped, justStopped, JUST_STOPPED_EVENT, keepRecordingInto, type JustStopped } from '@/lib/resumeRecording';

function agoLabel(at: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return 'just now';
  return minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`;
}

/**
 * For 20 minutes after a recording stops: "Stopped by mistake? Keep recording" adds a new recording to the end of the
 * same meeting (when it stops, Minuet asks before rewriting the notes). With meetingId, shows only on that meeting's page.
 */
export function KeepRecordingBanner({ meetingId, className = '' }: { meetingId?: string; className?: string }) {
  const router = useRouter();
  const { isRecording } = useRecordingState();
  const [stopped, setStopped] = useState<JustStopped | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const refresh = () => {
      setStopped(justStopped());
      setNow(Date.now());
    };
    refresh();
    window.addEventListener(JUST_STOPPED_EVENT, refresh);
    const timer = window.setInterval(refresh, 30_000);
    return () => {
      window.removeEventListener(JUST_STOPPED_EVENT, refresh);
      window.clearInterval(timer);
    };
  }, []);

  if (!stopped || isRecording) return null;
  if (meetingId && stopped.id !== meetingId) return null;

  return (
    <div role="region" aria-label="Keep recording" className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-moss/25 bg-sage px-4 py-3 ${className}`}>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-ink">
          Recording stopped {agoLabel(stopped.at, now)}
          {!meetingId && <span className="font-normal text-gray-700"> · {stopped.title}</span>}
        </p>
        <p className="mt-0.5 text-xs text-gray-700">Stopped by mistake, or the meeting kept going? Keep recording adds to this same meeting.</p>
      </div>
      <button
        type="button"
        onClick={() => {
          Analytics.trackButtonClick('keep_recording', meetingId ? 'meeting_banner' : 'home_banner');
          keepRecordingInto(stopped.id, stopped.title, (path) => router.push(path));
        }}
        className="inline-flex h-9 items-center gap-2 rounded-full bg-ink px-4 text-sm font-semibold text-white hover:bg-moss focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss focus-visible:ring-offset-2 focus-visible:ring-offset-sage"
      >
        <Mic className="h-4 w-4" aria-hidden="true" />
        Keep recording
      </button>
      <button
        type="button"
        onClick={() => clearJustStopped()}
        className="rounded-md p-1.5 text-gray-600 hover:bg-white/60 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss"
        aria-label="Dismiss"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
