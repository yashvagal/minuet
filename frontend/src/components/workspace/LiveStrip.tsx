'use client';

import { useState } from 'react';
import type { ReactNode } from 'react';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { useTranscripts } from '@/contexts/TranscriptContext';
import { speakerDisplay } from '@/lib/speakers';

/**
 * In a narrow window the live transcript is one line under My notes (the last thing said); Show opens all of it.
 */
export function LiveStrip({ transcript }: { transcript: ReactNode }) {
  const { transcripts } = useTranscripts();
  const [open, setOpen] = useState(false);
  const last = transcripts[transcripts.length - 1];
  const who = last ? speakerDisplay(last.speaker) : null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mx-5 mb-4 flex h-12 flex-shrink-0 items-center gap-3 rounded-xl border border-gray-200 bg-gray-100 px-4 text-left text-ink hover:border-gray-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss short:mx-4 short:mb-2 short:h-9"
      >
        <span className="flex-none text-xs font-semibold text-moss">Live</span>
        <span className="min-w-0 flex-1 truncate text-sm">
          {last ? (
            <>
              {who && <b className="font-semibold">{who}: </b>}
              {last.text}
            </>
          ) : (
            <span className="text-gray-600">Listening for speech...</span>
          )}
        </span>
        <span className="flex-none text-[13px] font-medium text-moss">Show transcript</span>
      </button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
          <SheetTitle className="border-b border-gray-200 px-5 py-4 text-base">Live transcript</SheetTitle>
          <div className="min-h-0 flex-1 overflow-y-auto">{transcript}</div>
        </SheetContent>
      </Sheet>
    </>
  );
}
