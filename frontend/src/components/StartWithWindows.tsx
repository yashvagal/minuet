'use client';

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/switch';
import { SettingCard } from '@/components/settings/SettingsUI';

/** Settings > General: start Minuet at login, hidden in the tray, so meeting cards show up on their own. */
export function StartWithWindows() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    invoke<boolean>('autostart_get')
      .then(setEnabled)
      .catch(() => setEnabled(null));
  }, []);

  const change = async (next: boolean) => {
    setSaving(true);
    try {
      setEnabled(await invoke<boolean>('autostart_set', { enabled: next }));
    } catch (error) {
      toast.error(String(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingCard
      title="Open Minuet when your computer starts"
      description="Minuet waits quietly in the tray, so the meeting card pops up before each meeting without you opening the app."
      control={
        <Switch
          checked={enabled ?? false}
          disabled={enabled === null || saving}
          onCheckedChange={change}
          aria-label="Open Minuet when your computer starts"
        />
      }
    />
  );
}
