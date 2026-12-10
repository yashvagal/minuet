"use client";

import { useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Copy, FolderOpen, Mic, RefreshCw } from 'lucide-react';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { clearJustStopped, setResumeTarget } from '@/lib/resumeRecording';
import Analytics from '@/lib/analytics';
import { RetranscribeDialog } from './RetranscribeDialog';
import { useConfig } from '@/contexts/ConfigContext';


interface TranscriptButtonGroupProps {
  transcriptCount: number;
  onCopyTranscript: () => void;
  onOpenMeetingFolder: () => Promise<void>;
  meetingId?: string;
  meetingFolderPath?: string | null;
  onRefetchTranscripts?: () => Promise<void>;
}


export function TranscriptButtonGroup({
  transcriptCount,
  onCopyTranscript,
  onOpenMeetingFolder,
  meetingId,
  meetingFolderPath,
  onRefetchTranscripts,
}: TranscriptButtonGroupProps) {
  const { betaFeatures } = useConfig();
  const [showRetranscribeDialog, setShowRetranscribeDialog] = useState(false);
  const router = useRouter();
  const { isRecording } = useRecordingState();
  const [resuming, setResuming] = useState(false);

  // Like picking a meeting back up: record again and add it to the end of this meeting's transcript.
  const handleResume = useCallback(async () => {
    if (!meetingId || isRecording || resuming) return;
    setResuming(true);
    try {
      const meta = await invoke<{ title?: string }>('api_get_meeting_metadata', { meetingId }).catch(() => null);
      setResumeTarget(meetingId, meta?.title || 'Meeting');
      sessionStorage.setItem('autoStartRecording', 'true');
      Analytics.trackButtonClick('resume_recording', 'meeting_details');
      clearJustStopped();
      toast.success('Recording again', { description: 'It joins the end of this meeting. When you stop, Minuet asks before rewriting the notes.' });
      router.push('/');
    } catch (error) {
      toast.error("Couldn't resume", { description: String(error) });
    } finally {
      setResuming(false);
    }
  }, [meetingId, isRecording, resuming, router]);

  const handleRetranscribeComplete = useCallback(async () => {
    // Refetch transcripts to show the updated data
    if (onRefetchTranscripts) {
      await onRefetchTranscripts();
    }
  }, [onRefetchTranscripts]);

  return (
    <div className="flex items-center justify-center w-full gap-2">
      {meetingId && (
        <Button
          size="sm"
          variant="outline"
          className="px-3"
          onClick={() => void handleResume()}
          disabled={isRecording || resuming}
          title={isRecording ? 'Stop the current recording first' : 'Record again and add it to this meeting'}
        >
          <Mic />
          <span>Keep recording</span>
        </Button>
      )}
      <ButtonGroup>
        <Button
          variant="outline"
          size="sm"
          className="px-2 @[22rem]:px-3"
          onClick={() => {
            Analytics.trackButtonClick('copy_transcript', 'meeting_details');
            onCopyTranscript();
          }}
          disabled={transcriptCount === 0}
          title={transcriptCount === 0 ? 'No transcript available' : 'Copy Transcript'}
        >
          <Copy />
          <span className="hidden @[22rem]:inline">Copy</span>
        </Button>

        <Button
          size="sm"
          variant="outline"
          className="px-2 @[22rem]:px-4"
          onClick={() => {
            Analytics.trackButtonClick('open_recording_folder', 'meeting_details');
            onOpenMeetingFolder();
          }}
          title="Open Recording Folder"
        >
          <FolderOpen className="@[22rem]:mr-2" size={18} />
          <span className="hidden @[22rem]:inline">Recording</span>
        </Button>

        {betaFeatures.importAndRetranscribe && meetingId && meetingFolderPath && (
          <Button
            size="sm"
            variant="outline"
            className="bg-honey-soft hover:bg-honey border-[#EBD9A6] dark:border-transparent dark:hover:text-night text-ink px-2 @[22rem]:px-4"
            onClick={() => {
              Analytics.trackButtonClick('enhance_transcript', 'meeting_details');
              setShowRetranscribeDialog(true);
            }}
            title="Retranscribe to enhance your recorded audio"
          >
            <RefreshCw className="@[22rem]:mr-2" size={18} />
            <span className="hidden @[22rem]:inline">Enhance</span>
          </Button>
        )}
      </ButtonGroup>

      {betaFeatures.importAndRetranscribe && meetingId && meetingFolderPath && (
        <RetranscribeDialog
          open={showRetranscribeDialog}
          onOpenChange={setShowRetranscribeDialog}
          meetingId={meetingId}
          meetingFolderPath={meetingFolderPath}
          onComplete={handleRetranscribeComplete}
        />
      )}
    </div>
  );
}
