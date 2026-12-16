'use client';

import React, { useEffect, useRef, useState } from 'react';
import { SnapshotStrip } from './SnapshotStrip';
import { readWorkspace, useWorkspace, writeWorkspace } from '@/lib/workspace/store';

/**
 * My notes while recording: the main thing on Home, full height. Jot shorthand; after the meeting Minuet turns it
 * into full notes using the transcript, keeping your points as the backbone.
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
      void writeWorkspace('liveNotes', { ...current, text: value, startedAt: current?.startedAt ?? new Date().toISOString() });
    }, 400);
  };

  const shots = live?.snapshots ?? [];

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col gap-2" aria-label="My notes">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <label htmlFor="minuet-notepad" className="font-display text-[22px] font-bold text-ink short:text-lg">
          My notes
        </label>
        <span className="text-[13px] text-gray-600 short:hidden">Jot what matters. Minuet fills in the rest from the transcript afterwards.</span>
      </div>
      {shots.length > 0 && <SnapshotStrip shots={shots} className="short:hidden" />}
      <textarea
        id="minuet-notepad"
        value={text}
        onChange={(e) => onChange(e.target.value)}
        placeholder={'- pricing concern\n- send deck Friday\n- Ana owns rollout'}
        className="min-h-0 flex-1 resize-none rounded-xl border border-gray-200 bg-white px-4 py-3 text-[16px] leading-7 text-ink outline-none placeholder:text-gray-400 focus:border-gray-400 dark:bg-gray-100 short:py-2 short:text-[15px] short:leading-6"
      />
    </section>
  );
}
