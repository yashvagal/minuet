'use client';

import { useEffect, useState } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';

import { SettingsCard } from '@/components/settings/SettingsUI';
import { getThemePref, setThemePref, type ThemePref } from '@/lib/theme';

const OPTIONS: { value: ThemePref; label: string; icon: typeof Sun }[] = [
  { value: 'system', label: 'Match my computer', icon: Monitor },
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
];

/** Settings > General: light, dark (Minuet's greens) or follow the computer. */
export function AppearanceSettings() {
  const [pref, setPref] = useState<ThemePref>('system');
  useEffect(() => setPref(getThemePref()), []);

  return (
    <SettingsCard title="Appearance" description="Dark mode uses Minuet's own greens, with paper-colored text.">
      <div role="radiogroup" aria-label="Appearance" className="inline-flex flex-wrap gap-1 rounded-full border border-gray-200 bg-gray-50 p-1">
        {OPTIONS.map(({ value, label, icon: Icon }) => {
          const on = pref === value;
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => {
                setPref(value);
                setThemePref(value);
              }}
              className={`inline-flex h-9 items-center gap-2 rounded-full px-4 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss ${
                on ? 'bg-white text-ink shadow-sm' : 'text-gray-600 hover:text-ink'
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              {label}
            </button>
          );
        })}
      </div>
    </SettingsCard>
  );
}
