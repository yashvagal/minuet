'use client';

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

import { SettingCard } from '@/components/settings/SettingsUI';

type MemoryUsage = {
  total_mb: number;
  app_mb: number;
  windows_mb: number;
  notes_engine_mb: number;
  other_mb: number;
  speech_model: string | null;
};

function speechLine(model: string | null): string {
  if (!model) return 'No speech model loaded';
  if (model === 'Cloudflare') return 'Speech is transcribed on your Cloudflare account, so none is loaded here';
  return `Speech model loaded: ${model}`;
}

/** Settings > General: what Minuet is holding in memory right now, refreshed every few seconds while open. */
export function MemorySettings() {
  const [usage, setUsage] = useState<MemoryUsage | null>(null);

  useEffect(() => {
    let alive = true;
    const read = () =>
      invoke<MemoryUsage>('memory_usage')
        .then((u) => alive && setUsage(u))
        .catch(() => undefined);
    void read();
    const timer = window.setInterval(read, 5000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  const parts = usage
    ? [
        ['App', usage.app_mb],
        ['Windows', usage.windows_mb],
        ['Notes engine', usage.notes_engine_mb],
        ['Other', usage.other_mb],
      ].filter(([, mb]) => (mb as number) > 0)
    : [];

  return (
    <SettingCard
      title="Memory"
      description="What Minuet uses right now. The speech model only loads during a meeting on this computer, and the notes engine only while notes are written; both are released a few minutes after."
      control={
        <span className="whitespace-nowrap text-lg font-semibold tabular-nums text-ink">
          {usage ? `${usage.total_mb.toLocaleString()} MB` : '...'}
        </span>
      }
    >
      {usage && (
        <div className="space-y-1 text-xs leading-5 text-gray-500">
          <p className="tabular-nums">{parts.map(([label, mb]) => `${label} ${(mb as number).toLocaleString()} MB`).join(' · ')}</p>
          <p>{speechLine(usage.speech_model)}</p>
        </div>
      )}
    </SettingCard>
  );
}
