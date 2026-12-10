"use client";

import { Transcript, TranscriptSegmentData } from '@/types';
import { TranscriptView } from '@/components/TranscriptView';
import { VirtualizedTranscriptView } from '@/components/VirtualizedTranscriptView';
import { TranscriptButtonGroup } from './TranscriptButtonGroup';
import { SpeakerNamesBar } from './SpeakerNamesBar';
import { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { bestMatchingLine, searchLines } from '@/lib/transcriptFind';

/** Ask the transcript panel to show the line a passage of the notes came from. */
export const FIND_IN_TRANSCRIPT_EVENT = 'minuet-find-in-transcript';

interface TranscriptPanelProps {
  transcripts: Transcript[];
  customPrompt: string;
  onPromptChange: (value: string) => void;
  onCopyTranscript: () => void;
  onOpenMeetingFolder: () => Promise<void>;
  isRecording: boolean;
  disableAutoScroll?: boolean;

  // Optional pagination props (when using virtualization)
  usePagination?: boolean;
  segments?: TranscriptSegmentData[];
  hasMore?: boolean;
  isLoadingMore?: boolean;
  totalCount?: number;
  loadedCount?: number;
  onLoadMore?: () => void;

  // Retranscription props
  meetingId?: string;
  meetingFolderPath?: string | null;
  onRefetchTranscripts?: () => Promise<void>;
  /** Rewrites the notes from the transcript as it is now (offered after deleting a line). */
  onRewriteNotes?: () => void;
}

export function TranscriptPanel({
  transcripts,
  customPrompt,
  onPromptChange,
  onCopyTranscript,
  onOpenMeetingFolder,
  isRecording,
  disableAutoScroll = false,
  usePagination = false,
  segments,
  hasMore,
  isLoadingMore,
  totalCount,
  loadedCount,
  onLoadMore,
  meetingId,
  meetingFolderPath,
  onRefetchTranscripts,
  onRewriteNotes,
}: TranscriptPanelProps) {
  // Convert transcripts to segments if pagination is not used but we want virtualization
  const convertedSegments = useMemo(() => {
    if (usePagination && segments) {
      return segments;
    }
    // Convert transcripts to segments for virtualization
    return transcripts.map(t => ({
      id: t.id,
      timestamp: t.audio_start_time ?? 0,
      endTime: t.audio_end_time,
      speaker: t.speaker,
      text: t.text,
      confidence: t.confidence,
    }));
  }, [transcripts, usePagination, segments]);

  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [matchAt, setMatchAt] = useState(0);
  const [focusId, setFocusId] = useState<string | null>(null);
  const matches = useMemo(() => searchLines(convertedSegments, query), [convertedSegments, query]);
  const wantsEverything = !!query.trim() || !!focusId;

  // Search and "find" look through the whole meeting, so load the rest of a long transcript.
  useEffect(() => {
    if (wantsEverything && hasMore && !isLoadingMore) onLoadMore?.();
  }, [wantsEverything, hasMore, isLoadingMore, onLoadMore]);

  useEffect(() => {
    setMatchAt(0);
  }, [query]);

  useEffect(() => {
    if (!query.trim()) return;
    const index = matches[Math.min(matchAt, matches.length - 1)];
    setFocusId(index === undefined ? null : convertedSegments[index]?.id ?? null);
  }, [matches, matchAt, query, convertedSegments]);

  // "Find in transcript" from the notes.
  useEffect(() => {
    const onFind = (event: Event) => {
      const passage = (event as CustomEvent<string>).detail ?? '';
      const index = bestMatchingLine(convertedSegments, passage);
      if (index === null) {
        toast('No matching part of the transcript', {
          description: hasMore ? 'Try again in a moment, once the whole transcript has loaded.' : 'That part of the notes may come from your own notes or a slide.',
        });
        return;
      }
      setQuery('');
      setFocusId(convertedSegments[index].id);
    };
    window.addEventListener(FIND_IN_TRANSCRIPT_EVENT, onFind);
    return () => window.removeEventListener(FIND_IN_TRANSCRIPT_EVENT, onFind);
  }, [convertedSegments, hasMore]);

  const step = (delta: number) => {
    if (!matches.length) return;
    setMatchAt((at) => (at + delta + matches.length) % matches.length);
  };

  const copyLine = async (segment: TranscriptSegmentData) => {
    try {
      await navigator.clipboard.writeText(segment.text.trim());
      toast.success('Line copied');
    } catch {
      toast.error("Couldn't copy that line");
    }
  };

  const deleteLine = (segment: TranscriptSegmentData) => {
    if (!meetingId) return;
    const preview = segment.text.trim().slice(0, 80);
    toast('Delete this line from the transcript?', {
      description: `"${preview}${segment.text.trim().length > 80 ? '...' : ''}" can't be brought back.`,
      duration: 10_000,
      action: {
        label: 'Delete',
        onClick: async () => {
          try {
            await invoke('transcript_delete_line', { meetingId, transcriptId: segment.id });
            await onRefetchTranscripts?.();
            toast.success('Line deleted', {
              description: 'The notes still mention it until they are rewritten.',
              duration: 12_000,
              action: onRewriteNotes ? { label: 'Rewrite notes', onClick: () => onRewriteNotes() } : undefined,
            });
          } catch (error) {
            toast.error(String(error));
          }
        },
      },
    });
  };

  return (
    <div className="flex h-full min-w-0 w-full bg-white dark:bg-gray-100 flex-col relative @container">
      {/* Title area */}
      <div className="p-4 border-b border-gray-200">
        <TranscriptButtonGroup
          transcriptCount={usePagination ? (totalCount ?? convertedSegments.length) : (transcripts?.length || 0)}
          onCopyTranscript={onCopyTranscript}
          onOpenMeetingFolder={onOpenMeetingFolder}
          meetingId={meetingId}
          meetingFolderPath={meetingFolderPath}
          onRefetchTranscripts={onRefetchTranscripts}
        />
      </div>

      {convertedSegments.length > 0 && (
        <div className="flex items-center gap-2 border-b border-gray-200 px-4 py-2">
          {searchOpen || query ? (
            <>
              <Search className="h-4 w-4 flex-none text-gray-500" aria-hidden="true" />
              <input
                autoFocus
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') step(e.shiftKey ? -1 : 1);
                  if (e.key === 'Escape') {
                    setQuery('');
                    setSearchOpen(false);
                    setFocusId(null);
                  }
                }}
                placeholder="Search the transcript"
                aria-label="Search the transcript"
                className="min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-gray-500 focus:outline-none"
              />
              {query.trim() && (
                <span className="flex-none font-mono text-xs tabular-nums text-gray-600" aria-live="polite">
                  {matches.length ? `${Math.min(matchAt, matches.length - 1) + 1} of ${matches.length}` : 'No matches'}
                </span>
              )}
              <button type="button" onClick={() => step(-1)} disabled={!matches.length} className="flex h-7 w-7 items-center justify-center rounded-md text-gray-600 hover:bg-gray-100 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss" aria-label="Previous match">
                <ChevronUp className="h-4 w-4" aria-hidden="true" />
              </button>
              <button type="button" onClick={() => step(1)} disabled={!matches.length} className="flex h-7 w-7 items-center justify-center rounded-md text-gray-600 hover:bg-gray-100 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss" aria-label="Next match">
                <ChevronDown className="h-4 w-4" aria-hidden="true" />
              </button>
              <button type="button" onClick={() => { setQuery(''); setSearchOpen(false); setFocusId(null); }} className="flex h-7 w-7 items-center justify-center rounded-md text-gray-600 hover:bg-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss" aria-label="Close search">
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setSearchOpen(true)} className="flex h-8 flex-1 items-center gap-2 rounded-full border border-gray-200 px-3 text-left text-sm text-gray-600 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss">
              <Search className="h-4 w-4" aria-hidden="true" />
              Search the transcript
            </button>
          )}
        </div>
      )}

      {meetingId && !isRecording && (
        <SpeakerNamesBar meetingId={meetingId} segments={convertedSegments} onRenamed={onRefetchTranscripts} />
      )}

      {/* Transcript content - use virtualized view for better performance */}
      <div className="flex-1 overflow-hidden pb-4">
        <VirtualizedTranscriptView
          segments={convertedSegments}
          isRecording={isRecording}
          isPaused={false}
          isProcessing={false}
          isStopping={false}
          enableStreaming={false}
          showConfidence={true}
          disableAutoScroll={disableAutoScroll}
          hasMore={hasMore}
          isLoadingMore={isLoadingMore}
          totalCount={totalCount}
          loadedCount={loadedCount}
          onLoadMore={onLoadMore}
          highlight={query}
          focusId={focusId}
          onCopyLine={copyLine}
          onDeleteLine={meetingId ? deleteLine : undefined}
        />
      </div>

      {/* Custom prompt input at bottom of transcript section */}
      {!isRecording && convertedSegments.length > 0 && (
        <div className="p-1 border-t border-gray-200">
          <textarea
            placeholder="Anything the notes should know: who was there, what the meeting was for, terms to spell right."
            className="w-full px-3 py-2 border border-gray-200 rounded-md text-sm focus:outline-none focus:ring-1 focus:ring-indigo-500 focus:border-indigo-500 bg-white shadow-sm min-h-[80px] resize-y"
            value={customPrompt}
            onChange={(e) => onPromptChange(e.target.value)}
          />
        </div>
      )}
    </div>
  );
}
