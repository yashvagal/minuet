'use client';

import { useEffect, useState } from 'react';
import { Check, Mic } from 'lucide-react';
import { requestKeepRecordingAfterSave } from '@/lib/resumeRecording';

interface StatusOverlaysProps {
  // Status flags
  isProcessing: boolean;      // Processing transcription after recording stops
  isSaving: boolean;          // Saving transcript to database

  // Layout
  sidebarCollapsed: boolean;  // For responsive margin calculation
}

// Internal reusable component for individual status overlays
interface StatusOverlayProps {
  show: boolean;
  message: string;
  sidebarCollapsed: boolean;
}

function StatusOverlay({ show, message, sidebarCollapsed }: StatusOverlayProps) {
  const [keep, setKeep] = useState(false);
  useEffect(() => {
    if (!show) setKeep(false);
  }, [show]);
  if (!show) return null;

  return (
    <div className="fixed bottom-4 left-0 right-0 z-10">
      <div
        className="flex justify-center pl-8 transition-[margin] duration-300"
        style={{
          marginLeft: sidebarCollapsed ? '4rem' : '16rem'
        }}
      >
        <div className="flex w-full max-w-[750px] justify-center px-4 lg:w-2/3 lg:px-0">
          <div className="flex items-center gap-3 rounded-full border border-gray-200 bg-white py-1.5 pl-4 pr-1.5 shadow-lg">
            <div className="h-4 w-4 animate-spin rounded-full border-b-2 border-gray-900" aria-hidden="true"></div>
            <span className="text-sm text-gray-700" role="status">{message}</span>
            {/* Stopped by mistake: ask now, and recording starts again into the same meeting once it's saved. */}
            <button
              type="button"
              onClick={() => {
                requestKeepRecordingAfterSave();
                setKeep(true);
              }}
              disabled={keep}
              className="inline-flex h-8 items-center gap-1.5 rounded-full bg-ink px-3 text-xs font-semibold text-white hover:bg-moss disabled:bg-sage disabled:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss"
            >
              {keep ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Mic className="h-3.5 w-3.5" aria-hidden="true" />}
              {keep ? 'Recording again once saved' : 'Keep recording'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// Main exported component - renders multiple status overlays
export function StatusOverlays({
  isProcessing,
  isSaving,
  sidebarCollapsed
}: StatusOverlaysProps) {
  return (
    <>
      {/* Processing status overlay - shown after recording stops while finalizing transcription */}
      <StatusOverlay
        show={isProcessing}
        message="Finalizing transcription..."
        sidebarCollapsed={sidebarCollapsed}
      />

      {/* Saving status overlay - shown while saving transcript to database */}
      <StatusOverlay
        show={isSaving}
        message="Saving transcript..."
        sidebarCollapsed={sidebarCollapsed}
      />
    </>
  );
}
