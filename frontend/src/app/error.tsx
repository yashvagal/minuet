'use client';

import { useEffect } from 'react';
import { MessageSquareWarning, RotateCcw } from 'lucide-react';

import { openReportProblem } from '@/components/ReportProblemDialog';

/** Shown instead of a blank "Application error" screen when a page crashes. Your meetings are not affected. */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error('Page crashed:', error);
  }, [error]);

  return (
    <div className="flex h-screen items-center justify-center bg-paper px-6">
      <div className="w-full max-w-md rounded-xl border border-gray-200 bg-white p-6">
        <h1 className="font-display text-[22px] font-bold tracking-[-0.02em] text-ink">This screen hit a problem</h1>
        <p className="mt-2 text-sm leading-6 text-gray-600">
          Something on this page failed to load. Your meetings and notes are safe. Try again, or go back to Home.
        </p>
        {error?.message && (
          <p className="mt-3 break-words rounded-lg bg-gray-50 px-3 py-2 font-mono text-xs text-gray-600">{error.message}</p>
        )}
        <div className="mt-5 flex flex-wrap gap-2">
          <button
            onClick={reset}
            className="inline-flex h-9 items-center gap-2 rounded-full bg-ink px-4 text-sm font-semibold text-paper hover:bg-moss focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss focus-visible:ring-offset-2"
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            Try again
          </button>
          <button
            onClick={() => window.location.assign('/')}
            className="inline-flex h-9 items-center rounded-full border border-gray-300 bg-white px-4 text-sm font-medium text-ink hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss focus-visible:ring-offset-2"
          >
            Go to Home
          </button>
          <button
            onClick={() => openReportProblem(error?.message ? `This screen hit a problem: ${error.message}` : 'This screen hit a problem.')}
            className="inline-flex h-9 items-center gap-2 rounded-full border border-gray-300 bg-white px-4 text-sm font-medium text-ink hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss focus-visible:ring-offset-2"
          >
            <MessageSquareWarning className="h-4 w-4" aria-hidden="true" />
            Report this
          </button>
        </div>
      </div>
    </div>
  );
}
