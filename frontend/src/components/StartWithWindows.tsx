'use client';

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/switch';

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
    <div className="mt-4 flex max-w-3xl items-center justify-between gap-4 rounded-xl border border-gray-200 bg-white p-5">
      <div>
        <p className="text-sm font-medium text-ink">Open Minuet when your computer starts</p>
        <p className="text-sm text-gray-600">
          Minuet waits quietly in the tray, so the meeting card pops up before each meeting without you opening the app.
        </p>
      </div>
      <Switch
        checked={enabled ?? false}
        disabled={enabled === null || saving}
        onCheckedChange={change}
        aria-label="Open Minuet when your computer starts"
      />
    </div>
  );
}
