'use client';

import { useState } from 'react';
import { ArrowUp, Sparkles } from 'lucide-react';
import { ASK_MEETING_EVENT } from '@/lib/workspace/notesEdit';

/**
 * Ask about this meeting from right under the notes. Questions open the Ask Minuet panel with the answer; an
 * instruction like "make the notes shorter" comes back as a new version to apply.
 */
export function AskBar({ meetingId }: { meetingId: string }) {
  const [text, setText] = useState('');
  const send = (question: string) => {
    const q = question.trim();
    if (!q) return;
    window.dispatchEvent(new CustomEvent(ASK_MEETING_EVENT, { detail: { meetingId, question: q } }));
    setText('');
  };
  return (
    <div className="pointer-events-none sticky bottom-0 z-10 bg-gradient-to-t from-white via-white/95 to-transparent px-4 pb-4 pt-6 dark:from-paper dark:via-paper/95">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(text);
        }}
        className="pointer-events-auto mx-auto flex max-w-[640px] items-center gap-2 rounded-full border border-gray-200 bg-white py-1.5 pl-4 pr-1.5 shadow-[0_6px_24px_rgba(30,42,33,0.10)] focus-within:border-gray-400 dark:bg-gray-100"
      >
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Ask about this meeting, or tell Minuet how to change the notes"
          aria-label="Ask about this meeting"
          className="min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-gray-500 focus:outline-none"
        />
        {!text && (
          <button
            type="button"
            onClick={() => send('/follow-up')}
            className="hidden flex-none items-center gap-1.5 rounded-full border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-700 hover:border-gray-300 hover:bg-gray-50 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss sm:inline-flex"
          >
            <Sparkles className="h-3 w-3 text-moss" aria-hidden="true" />
            Follow-up email
          </button>
        )}
        <button
          type="submit"
          disabled={!text.trim()}
          className="flex h-8 w-8 flex-none items-center justify-center rounded-full bg-ink text-paper hover:bg-moss disabled:bg-gray-200 disabled:text-gray-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss focus-visible:ring-offset-2"
          aria-label="Ask"
        >
          <ArrowUp className="h-4 w-4" aria-hidden="true" />
        </button>
      </form>
    </div>
  );
}
