'use client';

import { useEffect, useState } from 'react';
import { Camera, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { sharingLabel, useScreensStatus } from '@/hooks/useScreensStatus';
import { takeSnapshot } from '@/lib/workspace/snapshot';

/** Room kept at the bar's right end for the pause, stop and sound bars (RecordingControls, placed over it). */
export const RECORDING_CONTROLS_ROOM = 'pr-[212px]';

function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/**
 * One dark bar across the top of Home while recording: the time, the meeting, whether someone is sharing, and
 * Snapshot. Pause and Stop sit at its right end (the existing controls, so stopping works exactly as before).
 */
export function RecordingBar({ title }: { title: string }) {
  const { activeDuration, isPaused } = useRecordingState();
  const status = useScreensStatus();
  const share = sharingLabel(status);
  const [snapping, setSnapping] = useState(false);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (activeDuration !== null) setSeconds(Math.floor(activeDuration));
  }, [activeDuration]);

  const snap = async () => {
    setSnapping(true);
    try {
      await takeSnapshot();
      toast.success('Snapshot added to this meeting');
    } catch (e) {
      toast.error("Couldn't take a snapshot", { description: String(e) });
    } finally {
      setSnapping(false);
    }
  };

  return (
    <div
      role="status"
      aria-label="Recording"
      className={`@container mx-5 mt-4 flex min-h-[52px] flex-shrink-0 items-center gap-3 rounded-2xl bg-night py-2 pl-4 text-[#F6F3EC] dark:bg-[#2A372C] dark:ring-1 dark:ring-white/10 short:mx-4 short:mt-2 ${RECORDING_CONTROLS_ROOM}`}
    >
      <span aria-hidden="true" className={`h-2.5 w-2.5 flex-none rounded-full ${isPaused ? 'bg-honey' : 'bg-[#E5654F] motion-safe:animate-pulse'}`} />
      <span className="flex-none text-[15px] font-semibold tabular-nums">{isPaused ? `Paused ${clock(seconds)}` : clock(seconds)}</span>
      <span className="hidden min-w-0 flex-1 truncate text-sm text-[#C7CCBD] @[36rem]:block" title={title}>{title}</span>
      {share && (
        <span className="min-w-0 flex-shrink truncate rounded-full bg-[#2F3D31] px-2.5 py-0.5 text-[13px] text-[#E1EAD9]" title={share}>
          {share}
          {status.caught > 0 ? ` · ${status.caught} ${status.caught === 1 ? 'screen' : 'screens'} caught` : status.catching ? ' · catching screens' : ''}
        </span>
      )}
      <button
        type="button"
        onClick={() => void snap()}
        disabled={snapping}
        title="Capture your screen now and add it to this meeting"
        className="ml-auto inline-flex h-8 flex-none items-center gap-1.5 rounded-lg border border-[#3F4F41] px-3 text-[13px] text-[#F6F3EC] hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-honey disabled:opacity-60"
      >
        {snapping ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Camera className="h-3.5 w-3.5" aria-hidden="true" />}
        <span className="hidden @[30rem]:inline">Snapshot</span>
      </button>
    </div>
  );
}
