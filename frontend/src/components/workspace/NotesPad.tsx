'use client';

import React, { useEffect, useRef, useState } from 'react';
import { NotebookPen } from 'lucide-react';
import { readWorkspace, useWorkspace, writeWorkspace } from '@/lib/workspace/store';

/**
 * The notepad next to the live transcript. Jot shorthand; after the meeting Minuet's Enhance agent turns
 * it into full notes using the transcript, keeping your points as the backbone.
 */
export function NotesPad() {
  const [live] = useWorkspace('liveNotes');
  const [text, setText] = useState(live?.text ?? '');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!readWorkspace('liveNotes')) void writeWorkspace('liveNotes', { text: '', startedAt: new Date().toISOString() });
  }, []);

  useEffect(() => {
    if (live && live.text !== text && document.activeElement?.id !== 'minuet-notepad') setText(live.text);
    // only react to outside changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live?.text]);

  const onChange = (value: string) => {
    setText(value);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const current = readWorkspace('liveNotes');
      void writeWorkspace('liveNotes', { text: value, startedAt: current?.startedAt ?? new Date().toISOString() });
    }, 400);
  };

  return (
    <aside className="flex w-80 shrink-0 flex-col border-l border-gray-200 bg-white pb-28">
      <div className="flex items-center gap-2 px-4 pb-2 pt-4">
        <NotebookPen className="h-4 w-4 text-gray-500" />
        <h2 className="text-sm font-semibold text-gray-900">My notes</h2>
      </div>
      <p className="px-4 pb-2 text-xs text-gray-500">Jot the points that matter. Minuet fills in the rest from the transcript afterwards.</p>
      <textarea
        id="minuet-notepad"
        value={text}
        onChange={(e) => onChange(e.target.value)}
        placeholder={'- pricing concern\n- send deck Friday\n- Ana owns rollout'}
        className="mx-4 flex-1 resize-none rounded-lg border border-gray-200 p-3 text-sm leading-6 text-gray-800 outline-none placeholder:text-gray-300 focus:border-gray-400"
        aria-label="My notes"
      />
    </aside>
  );
}
