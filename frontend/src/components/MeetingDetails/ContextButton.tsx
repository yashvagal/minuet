'use client';

import { useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

/**
 * "Add context" next to the meeting's date: what the notes should know (who was there, what it was for, terms to
 * spell right). It used to sit squeezed under the transcript.
 */
export function ContextButton({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const has = value.trim().length > 0;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="mt-1 flex-none whitespace-nowrap rounded-sm text-sm text-moss underline decoration-moss/40 underline-offset-[3px] hover:decoration-moss focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss"
        >
          {has ? 'Context added' : 'Add context'}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(380px,calc(100vw-2rem))] p-3">
        <label htmlFor="meeting-context" className="text-sm font-semibold text-ink">
          Anything the notes should know
        </label>
        <p className="mt-0.5 text-xs text-gray-600">Who was there, what the meeting was for, terms to spell right. Used the next time the notes are written.</p>
        <textarea
          id="meeting-context"
          autoFocus
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="mt-2 min-h-[96px] w-full resize-y rounded-md border border-gray-200 bg-white px-3 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-moss dark:bg-paper"
        />
      </PopoverContent>
    </Popover>
  );
}
