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
      <FileText className="mb-4 h-10 w-10 text-gray-400" aria-hidden="true" />
      <h3 className="mb-1.5 font-display text-xl font-bold tracking-[-0.02em] text-ink">
        No notes yet
      </h3>
      <p className="mb-6 max-w-sm text-sm leading-6 text-gray-600">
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
                className="h-9 gap-2 rounded-full bg-ink px-4 text-paper hover:bg-moss"
              >
                <Sparkles className="w-4 h-4" />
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
        <p className="mt-3 text-xs text-gray-600">
          Pick a summary model in Settings &gt; Summary first.
        </p>
      )}
    </motion.div>
  );
}
