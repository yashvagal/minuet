'use client';

import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { SettingsCard, SettingsPanel, primaryButtonClass } from '@/components/settings/SettingsUI';
import { Input } from '@/components/ui/input';
import { useWorkspace } from '@/lib/workspace/store';
import type { Profile } from '@/lib/workspace/types';

/** Who you are, so notes say "you" correctly and the AI knows your context. Stored on this computer. */
export function ProfileSettings() {
  const [profile, setProfile] = useWorkspace('profile');
  const [draft, setDraft] = useState<Profile>(profile);

  useEffect(() => setDraft(profile), [profile]);

  const field = (key: keyof Profile, label: string, placeholder: string) => (
    <label className="block">
      <span className="text-sm font-medium text-ink">{label}</span>
      <Input className="mt-1" value={draft[key]} placeholder={placeholder} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
    </label>
  );

  return (
    <SettingsPanel
      title="Profile"
      description="Helps Minuet write notes from your point of view and spell your world correctly. Added to every AI request; kept on this computer."
    >
      <SettingsCard>
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            {field('name', 'Name', 'Yash Vagal')}
            {field('role', 'Role', 'Founder and CEO')}
          </div>
          {field('company', 'Company', 'Studiko')}
          <label className="block">
            <span className="text-sm font-medium text-ink">About you and your work</span>
            <textarea
              value={draft.about}
              onChange={(e) => setDraft({ ...draft, about: e.target.value })}
              rows={5}
              maxLength={2000}
              placeholder="What you work on, the people and projects that come up, and how you like notes written (short bullets, owners on every task)."
              className="mt-1.5 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm leading-6 focus:outline-none focus-visible:ring-2 focus-visible:ring-moss"
            />
          </label>
          <div className="flex justify-end">
            <button
              onClick={async () => {
                await setProfile({ ...draft, about: draft.about.slice(0, 2000) });
                toast.success('Profile saved');
              }}
              className={primaryButtonClass}
            >
              Save
            </button>
          </div>
        </div>
      </SettingsCard>
    </SettingsPanel>
  );
}
