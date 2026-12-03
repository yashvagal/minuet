'use client';

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/switch';
import { isMac } from '@/lib/platform';

/** Settings > Recordings: keep shared slides and their text while a meeting records. */
export function SlideCatcherSettings() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    invoke<boolean>('slides_get').then(setEnabled).catch(() => setEnabled(null));
  }, []);

  const change = async (next: boolean) => {
    setSaving(true);
    try {
      setEnabled(await invoke<boolean>('slides_set', { enabled: next }));
    } catch (error) {
      toast.error(String(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-4 flex items-center justify-between gap-4 rounded-xl border border-gray-200 bg-white p-5">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-ink">Catch shared slides</p>
        <p className="text-sm text-gray-600">
          While a meeting records, Minuet keeps a picture of each new slide or document on your screen and reads its
          text, so your notes get the exact names and numbers. It looks only while recording, skips moments when
          Minuet is in front, and the pictures are encrypted like your snapshots.
          {isMac() ? ' Uses the Screen Recording permission.' : ''}
        </p>
      </div>
      <Switch
        checked={enabled ?? false}
        disabled={enabled === null || saving}
        onCheckedChange={change}
        aria-label="Catch shared slides"
        className="shrink-0"
      />
    </div>
  );
}
