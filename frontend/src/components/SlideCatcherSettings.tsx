'use client';

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/switch';
import { SettingCard } from '@/components/settings/SettingsUI';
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
    <SettingCard
      title="Catch shared slides"
      description={`While a meeting records, Minuet keeps a picture of each new slide or document on your screen and reads its text, so your notes get the exact names and numbers. It looks only while recording, skips moments when Minuet is in front, and the pictures are encrypted like your snapshots.${isMac() ? ' Uses the Screen Recording permission.' : ''}`}
      control={
        <Switch
          checked={enabled ?? false}
          disabled={enabled === null || saving}
          onCheckedChange={change}
          aria-label="Catch shared slides"
        />
      }
    />
  );
}
