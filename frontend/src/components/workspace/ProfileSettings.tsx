'use client';

import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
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
    <div className="max-w-2xl space-y-5 py-6">
      <div>
        <h3 className="font-display text-2xl font-bold tracking-[-0.02em] text-ink">Profile</h3>
        <p className="mt-1 text-sm text-gray-600">
          Helps Minuet write notes from your point of view and spell your world correctly. Added to every AI request; kept on this computer.
        </p>
      </div>
      <div className="space-y-4 rounded-xl border border-gray-200 bg-white p-5">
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
            placeholder="What you work on, the people and projects that come up, and how you like notes written (short bullets, owners on every task)."
            className="mt-1 w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm"
          />
        </label>
        <div className="flex justify-end">
          <button
            onClick={async () => {
              await setProfile({ ...draft, about: draft.about.slice(0, 2000) });
              toast.success('Profile saved');
            }}
            className="rounded-full bg-ink px-5 py-2 text-sm font-semibold text-white hover:bg-moss"
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
