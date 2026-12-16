'use client';

import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Copy, Trash2, X } from 'lucide-react';
import type { Snapshot } from '@/lib/workspace/store';

const images = new Map<string, string>();

function useImage(id: string): string | null {
  const [src, setSrc] = useState<string | null>(() => images.get(id) ?? null);
  useEffect(() => {
    if (!id) return setSrc(null);
    const cached = images.get(id);
    if (cached) return setSrc(cached);
    setSrc(null);
    let alive = true;
    invoke<string>('snapshot_image', { id })
      .then((url) => {
        images.set(id, url);
        if (alive) setSrc(url);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [id]);
  return src;
}

function Thumb({ shot, onOpen }: { shot: Snapshot; onOpen: () => void }) {
  const src = useImage(shot.id);
  const time = new Date(shot.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return (
    <button onClick={onOpen} className="group shrink-0 text-left" aria-label={`Open snapshot from ${time}`}>
      <div className="h-16 w-28 overflow-hidden rounded-md border border-gray-200 bg-gray-100">
        {src && <img src={src} alt="" className="h-full w-full object-cover transition-opacity group-hover:opacity-90" />}
      </div>
      <p className="mt-1 text-xs tabular-nums text-gray-600">{shot.text ? `Slide · ${time}` : time}</p>
    </button>
  );
}

/** Thumbnails of a meeting's screen snapshots; click one to see it full size. */
export function SnapshotStrip({
  shots,
  onDelete,
  className = '',
  wrap = false,
}: {
  shots: Snapshot[];
  onDelete?: (id: string) => void;
  className?: string;
  /** Wrap onto more rows (the Screens tab) instead of one scrolling row. */
  wrap?: boolean;
}) {
  const [open, setOpen] = useState<Snapshot | null>(null);
  const src = useImage(open?.id ?? '');

  return (
    <>
      <div className={`flex gap-2 pb-1 ${wrap ? 'flex-wrap gap-y-3' : 'overflow-x-auto'} ${className}`}>
        {shots.map((shot) => (
          <Thumb key={shot.id} shot={shot} onOpen={() => setOpen(shot)} />
        ))}
      </div>
      <DialogPrimitive.Root open={open !== null} onOpenChange={(next) => !next && setOpen(null)}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-[100] bg-ink/90" />
          <DialogPrimitive.Content className="fixed inset-0 z-[101] flex flex-col p-6 outline-none" aria-describedby={undefined}>
            <DialogPrimitive.Title className="sr-only">Screen snapshot</DialogPrimitive.Title>
            <div className="mb-3 flex items-center justify-end gap-2">
              {onDelete && open && (
                <button
                  onClick={() => {
                    onDelete(open.id);
                    setOpen(null);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 text-sm text-white hover:bg-white/20"
                >
                  <Trash2 className="h-4 w-4" /> Delete
                </button>
              )}
              <DialogPrimitive.Close className="rounded-full bg-white/10 p-2 text-white hover:bg-white/20" aria-label="Close">
                <X className="h-4 w-4" />
              </DialogPrimitive.Close>
            </div>
            <div className="flex min-h-0 flex-1 items-center justify-center" onClick={() => setOpen(null)}>
              {src && <img src={src} alt="Screen snapshot" onClick={(e) => e.stopPropagation()} className="max-h-full max-w-full rounded-lg object-contain shadow-2xl" />}
            </div>
            {open?.text && (
              <div className="mx-auto mt-3 flex w-full max-w-3xl items-start gap-3 rounded-lg bg-white/10 p-3 text-white">
                <p className="max-h-28 min-w-0 flex-1 overflow-y-auto whitespace-pre-line text-sm leading-relaxed">{open.text}</p>
                <button
                  onClick={() => void navigator.clipboard.writeText(open.text ?? '')}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 text-sm hover:bg-white/20"
                >
                  <Copy className="h-4 w-4" /> Copy text
                </button>
              </div>
            )}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </>
  );
}
