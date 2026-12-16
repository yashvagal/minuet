'use client';

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { ChoiceSelect } from '@/components/ui/choice-select';
import { SettingCard } from '@/components/settings/SettingsUI';
import { isMac } from '@/lib/platform';

type Mode = 'auto' | 'snapshot' | 'off';

const OPTIONS: Array<{ value: Mode; label: string }> = [
  { value: 'auto', label: 'Catch them automatically' },
  { value: 'snapshot', label: 'Only when I press Snapshot' },
  { value: 'off', label: 'Off' },
];

/** Settings > Recordings: keep what people share on screen, and its text, while a meeting records. */
export function SlideCatcherSettings() {
  const [mode, setMode] = useState<Mode | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    invoke<Mode>('screens_mode_get').then(setMode).catch(() => setMode(null));
  }, []);

  const change = async (next: Mode) => {
    setSaving(true);
    try {
      setMode(await invoke<Mode>('screens_mode_set', { mode: next }));
    } catch (error) {
      toast.error(String(error));
    } finally {
      setSaving(false);
    }
  };

  const how = isMac()
    ? "On a Mac it can't yet tell a shared screen from anything else you have open, so the automatic option watches your whole screen while a meeting records (Screen Recording permission). On a Mac the default is Snapshot only."
    : 'It notices when someone shares in Zoom, Teams or Meet and looks at the call window only, even when the call is behind other windows.';

  return (
    <SettingCard
      title="Shared screens"
      description={`Minuet keeps a picture of each new slide or document someone shares and reads its text, so your notes get the exact names and numbers. ${how} Pictures are encrypted like your snapshots and never leave this computer.`}
      control={
        <ChoiceSelect
          value={mode ?? (isMac() ? 'snapshot' : 'auto')}
          options={OPTIONS}
          onChange={(next) => void change(next)}
          disabled={mode === null || saving}
          aria-label="Shared screens"
          size="sm"
        />
      }
    />
  );
}
