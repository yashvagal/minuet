'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Camera, Loader2, NotebookPen } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import type { Snapshot } from '@/lib/workspace/store';
import { SnapshotStrip } from './SnapshotStrip';
import { readWorkspace, useWorkspace, writeWorkspace } from '@/lib/workspace/store';

/**
 * The notepad next to the live transcript. Jot shorthand; after the meeting Minuet's Enhance agent turns
 * it into full notes using the transcript, keeping your points as the backbone.
 */
export function NotesPad() {
  const [live] = useWorkspace('liveNotes');
  const [text, setText] = useState(live?.text ?? '');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [snapping, setSnapping] = useState(false);

  const snap = async () => {
    setSnapping(true);
    try {
      const shot = await invoke<Snapshot>('snapshot_capture');
      const current = readWorkspace('liveNotes');
      await writeWorkspace('liveNotes', {
        text: current?.text ?? text,
        startedAt: current?.startedAt ?? new Date().toISOString(),
        snapshots: [...(current?.snapshots ?? []), shot],
      });
      toast.success('Snapshot added to this meeting');
    } catch (e) {
      toast.error(String(e));
    } finally {
      setSnapping(false);
    }
  };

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

  return (
    <aside className="flex w-80 shrink-0 flex-col border-l border-gray-200 bg-white pb-28">
      <div className="flex items-center gap-2 px-4 pb-2 pt-4">
        <NotebookPen className="h-4 w-4 text-gray-500" />
        <h2 className="flex-1 text-sm font-semibold text-gray-900">My notes</h2>
        <button
          onClick={snap}
          disabled={snapping}
          title="Minuet hides for a moment and captures your screen"
          className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 px-2.5 py-1 text-xs font-medium text-gray-700 hover:border-gray-300 disabled:opacity-60"
        >
          {snapping ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Camera className="h-3.5 w-3.5" />} Snapshot
        </button>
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
      {(live?.snapshots?.length ?? 0) > 0 && <SnapshotStrip shots={live!.snapshots!} className="mx-4 mt-3" />}
    </aside>
  );
}
