'use client';

import { motion } from 'framer-motion';
import { FileText, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';

interface EmptyStateSummaryProps {
  onGenerate: () => void;
  hasModel: boolean;
  isGenerating?: boolean;
  error?: string | null;
}

export function EmptyStateSummary({
  onGenerate,
  hasModel,
  isGenerating = false,
  error = null,
}: EmptyStateSummaryProps) {
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.3, ease: 'easeOut' }}
      className="flex flex-col items-center justify-center h-full p-8 text-center"
    >
      <span className="mb-5 flex h-16 w-16 items-center justify-center rounded-2xl bg-sage" aria-hidden="true"><FileText className="h-8 w-8 text-moss" /></span>
      <h3 className="mb-2 font-display text-3xl font-bold tracking-[-0.03em] text-ink">
        No notes yet
      </h3>
      <p className="mb-8 max-w-md text-base leading-7 text-gray-600">
        Write notes from this transcript: what was discussed, what was decided, and who does what next.
      </p>

      {error && (
        <p role="alert" className="mb-4 max-w-md rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}

      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <div>
              <Button
                onClick={onGenerate}
                disabled={!hasModel || isGenerating}
                className="h-12 gap-2 rounded-full bg-ink px-7 text-base font-semibold text-paper hover:bg-moss"
              >
                <Sparkles className="h-5 w-5" />
                {isGenerating ? 'Writing...' : error ? 'Try again' : 'Write notes'}
              </Button>
            </div>
          </TooltipTrigger>
          {!hasModel && (
            <TooltipContent>
              <p>Pick a summary model in Settings first</p>
            </TooltipContent>
          )}
        </Tooltip>
      </TooltipProvider>

      {!hasModel && (
        <p className="mt-4 text-sm text-gray-600">
          Pick a summary model in Settings &gt; Summary first.
        </p>
      )}
    </motion.div>
  );
}
