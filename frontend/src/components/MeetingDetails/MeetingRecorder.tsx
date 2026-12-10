'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Sparkles, Square } from 'lucide-react';
import { toast } from 'sonner';
import { RecordingStatus, useRecordingState } from '@/contexts/RecordingStateContext';
import { keepRecordingInto, peekResumeTarget, stopRecordingAnywhere } from '@/lib/resumeRecording';
import { clearNotesNeedRewrite, notesNeedRewrite, NOTES_STALE_EVENT, type StaleNotes } from '@/lib/notesStale';

/**
 * The meeting's own recorder, like a tape recorder in the note: Record adds more to the end of this meeting, and
 * while that recording runs the same spot reads Recording with a Stop button.
 */
export function MeetingRecorderButton({ meetingId, title }: { meetingId: string; title: string }) {
  const router = useRouter();
  const { isRecording, status } = useRecordingState();
  const [stopping, setStopping] = useState(false);
  const busy = status === RecordingStatus.STOPPING || status === RecordingStatus.PROCESSING_TRANSCRIPTS || status === RecordingStatus.SAVING || status === RecordingStatus.STARTING;
  const intoThis = isRecording && peekResumeTarget()?.id === meetingId;

  useEffect(() => {
    if (!isRecording) setStopping(false);
  }, [isRecording]);

  if (intoThis) {
    return (
      <button
        type="button"
        onClick={() => {
          setStopping(true);
          void stopRecordingAnywhere().catch((error) => {
            setStopping(false);
            toast.error("Couldn't stop the recording", { description: String(error) });
          });
        }}
        disabled={stopping}
        className="inline-flex h-8 shrink-0 items-center gap-2 rounded-full bg-[#D9483B] pl-3 pr-3.5 text-xs font-semibold text-[#ffffff] hover:bg-[#C23B2F] disabled:opacity-70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss focus-visible:ring-offset-2"
        aria-label="Stop recording"
      >
        <span className="h-2 w-2 rounded-full bg-[#ffffff] motion-safe:animate-pulse" aria-hidden="true" />
        {stopping ? 'Stopping' : 'Recording'}
        <Square className="h-3 w-3 fill-current" aria-hidden="true" />
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={() => keepRecordingInto(meetingId, title, (path) => router.push(path))}
      disabled={isRecording || busy}
      title={isRecording ? 'Another recording is running' : 'Record more of this meeting'}
      className="inline-flex h-8 shrink-0 items-center gap-2 rounded-full border border-gray-200 bg-white pl-3 pr-3.5 text-xs font-semibold text-gray-800 hover:border-gray-300 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss"
    >
      <span className="h-2 w-2 rounded-full bg-[#D9483B]" aria-hidden="true" />
      Record more
    </button>
  );
}

function addedLabel(entry: StaleNotes): string {
  const time = new Date(entry.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return entry.parts > 1 ? `${entry.parts} more parts were recorded, the last at ${time}.` : `More was recorded at ${time}.`;
}

/**
 * After Keep recording: the notes don't cover the new part yet. Ask before remaking them, since the user may have
 * edited the notes and a rewrite replaces them.
 */
export function RewriteNotesPrompt({
  meetingId,
  hasSummary,
  isSummaryLoading,
  onRewrite,
}: {
  meetingId: string;
  hasSummary: boolean;
  isSummaryLoading: boolean;
  onRewrite: () => void;
}) {
  const [entry, setEntry] = useState<StaleNotes | null>(null);

  useEffect(() => {
    const refresh = () => setEntry(notesNeedRewrite(meetingId));
    refresh();
    window.addEventListener(NOTES_STALE_EVENT, refresh);
    return () => window.removeEventListener(NOTES_STALE_EVENT, refresh);
  }, [meetingId]);

  // Any rewrite (this button, the toolbar, or notes written for the first time) covers the new part.
  useEffect(() => {
    if (isSummaryLoading) clearNotesNeedRewrite(meetingId);
  }, [isSummaryLoading, meetingId]);

  if (!entry || !hasSummary || isSummaryLoading) return null;

  return (
    <div role="region" aria-label="Rewrite the notes" className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-honey/60 bg-honey/15 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-ink">Rewrite the notes to include the new part?</p>
        <p className="mt-0.5 text-xs text-gray-700">{addedLabel(entry)} Rewriting replaces the current notes, including any edits.</p>
      </div>
      <button
        type="button"
        onClick={() => {
          clearNotesNeedRewrite(meetingId);
          onRewrite();
        }}
        className="inline-flex h-9 items-center gap-2 rounded-full bg-ink px-4 text-sm font-semibold text-white hover:bg-moss focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss focus-visible:ring-offset-2"
      >
        <Sparkles className="h-4 w-4" aria-hidden="true" />
        Rewrite notes
      </button>
      <button
        type="button"
        onClick={() => clearNotesNeedRewrite(meetingId)}
        className="h-9 rounded-full px-3 text-sm font-medium text-gray-700 hover:bg-white/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss"
      >
        Keep these notes
      </button>
    </div>
  );
}
