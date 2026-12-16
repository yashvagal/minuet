"use client";

import { useState, useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { RefreshCw } from 'lucide-react';
import Analytics from '@/lib/analytics';
import { RetranscribeDialog } from './RetranscribeDialog';
import { useConfig } from '@/contexts/ConfigContext';

interface TranscriptButtonGroupProps {
  meetingId?: string;
  meetingFolderPath?: string | null;
  onRefetchTranscripts?: () => Promise<void>;
}

/**
 * The transcript pane's own action: Enhance (retranscribe the recording). Record more sits by the title, and Copy
 * transcript / Open recording folder are in the meeting's More menu.
 */
export function TranscriptButtonGroup({ meetingId, meetingFolderPath, onRefetchTranscripts }: TranscriptButtonGroupProps) {
  const { betaFeatures } = useConfig();
  const [showRetranscribeDialog, setShowRetranscribeDialog] = useState(false);

  const handleRetranscribeComplete = useCallback(async () => {
    if (onRefetchTranscripts) await onRefetchTranscripts();
  }, [onRefetchTranscripts]);

  if (!betaFeatures.importAndRetranscribe || !meetingId || !meetingFolderPath) return null;

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="bg-honey-soft hover:bg-honey border-[#EBD9A6] dark:border-transparent dark:hover:text-night text-ink px-2 @[22rem]:px-3"
        onClick={() => {
          Analytics.trackButtonClick('enhance_transcript', 'meeting_details');
          setShowRetranscribeDialog(true);
        }}
        title="Retranscribe to enhance your recorded audio"
      >
        <RefreshCw className="@[22rem]:mr-1" size={16} />
        <span className="hidden @[22rem]:inline">Enhance</span>
      </Button>
      <RetranscribeDialog
        open={showRetranscribeDialog}
        onOpenChange={setShowRetranscribeDialog}
        meetingId={meetingId}
        meetingFolderPath={meetingFolderPath}
        onComplete={handleRetranscribeComplete}
      />
    </>
  );
}
