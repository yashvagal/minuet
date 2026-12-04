"use client";

import { useEffect, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";

import { SettingsCard } from "@/components/settings/SettingsUI";
import { getThemePref, setThemePref, type ThemePref } from "@/lib/theme";

const OPTIONS: { value: ThemePref; label: string; icon: typeof Sun }[] = [
  { value: "system", label: "Match my computer", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];

/** Settings > General: light, dark (Minuet's greens) or follow the computer. */
export function AppearanceSettings() {
  const [pref, setPref] = useState<ThemePref>("system");
  useEffect(() => setPref(getThemePref()), []);

  return (
    <SettingsCard
      title="Appearance"
      description="Dark mode uses Minuet's own greens, with paper-colored text."
    >
      {/* Wrapped so the card's row spacing (which zeroes a lone child's top and bottom padding) leaves the track's padding alone. */}
      <div>
        <div
          role="radiogroup"
          aria-label="Appearance"
          className="inline-flex max-w-full items-center gap-1.5 overflow-x-auto rounded-full bg-gray-100 p-1.5 dark:bg-paper"
        >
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
                className={`inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-full px-5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-moss ${
                  on
                    ? "bg-white text-ink shadow-[0_1px_2px_rgba(0,0,0,0.08)] dark:bg-sage dark:shadow-none"
                    : "text-gray-600 hover:text-ink"
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                {label}
              </button>
            );
          })}
        </div>
      </div>
    </SettingsCard>
  );
}
