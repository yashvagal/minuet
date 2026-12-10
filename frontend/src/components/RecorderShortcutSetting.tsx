'use client';

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Switch } from '@/components/ui/switch';
import { SettingRow } from '@/components/settings/SettingsUI';
import { ShortcutPicker, prettyShortcut } from '@/components/DictationSettings';
import { isMac } from '@/lib/platform';

type Status = { enabled: boolean; shortcut: string; registered: string | null; error: string | null };

const PRESETS = ['ctrl+alt+r', 'ctrl+alt+m', 'ctrl+shift+alt+r'];

/** Settings > Recordings: one shortcut that starts and stops recording from any app. */
export function RecorderShortcutSetting() {
  const [status, setStatus] = useState<Status | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    invoke<Status>('recorder_shortcut_get').then(setStatus).catch(() => setStatus(null));
  }, []);

  if (!status) return null;

  const save = async (enabled: boolean, shortcut: string) => {
    setSaving(true);
    try {
      setStatus(await invoke<Status>('recorder_shortcut_set', { enabled, shortcut }));
    } finally {
      setSaving(false);
    }
  };

  const keys = prettyShortcut(status.shortcut).replace('Ctrl', isMac() ? 'Control' : 'Ctrl');
  return (
    <div>
      <SettingRow
        title="Start and stop recording with a shortcut"
        description={
          <>
            Press <b className="font-semibold text-ink">{keys}</b> in any app to start recording, and again to stop and save. Stopping leaves
            your call in front.
          </>
        }
        control={
          <Switch
            checked={status.enabled}
            disabled={saving}
            onCheckedChange={(enabled) => void save(enabled, status.shortcut)}
            aria-label="Start and stop recording with a shortcut"
          />
        }
      />
      {status.enabled && (
        <div className="mt-3">
          <ShortcutPicker value={status.shortcut} presets={PRESETS} disabled={saving} onChange={(shortcut) => void save(true, shortcut)} />
        </div>
      )}
      {status.error && <p className="mt-2 text-sm text-red-700">{status.error}</p>}
    </div>
  );
}
