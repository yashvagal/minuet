'use client';

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useRouter } from 'next/navigation';
import { KeyRound } from 'lucide-react';

type Plan = { plan: 'beta' | 'active' | 'trial' | 'needed'; trial_days_left: number | null };

/** Sidebar line during the free trial (and after it), opening Settings > General where the plan lives. */
export function TrialNotice() {
  const router = useRouter();
  const [plan, setPlan] = useState<Plan | null>(null);

  useEffect(() => {
    const load = () => invoke<Plan>('license_status').then(setPlan).catch(() => setPlan(null));
    void load();
    const timer = window.setInterval(load, 60 * 60 * 1000);
    window.addEventListener('focus', load);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, []);

  if (!plan || (plan.plan !== 'trial' && plan.plan !== 'needed')) return null;
  const days = plan.trial_days_left ?? 0;
  const ended = plan.plan === 'needed';

  return (
    <button
      onClick={() => router.push('/settings')}
      className={`mt-2 flex w-full min-h-[36px] items-center justify-center gap-2 rounded-full border px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss ${
        ended ? 'border-moss bg-ink text-paper hover:bg-moss' : 'border-gray-200 bg-white text-ink hover:border-gray-300'
      }`}
    >
      <KeyRound className={`h-4 w-4 ${ended ? 'text-honey' : 'text-moss'}`} aria-hidden="true" />
      {ended ? 'Trial ended: get Minuet' : `Free trial: ${days} ${days === 1 ? 'day' : 'days'} left`}
    </button>
  );
}
