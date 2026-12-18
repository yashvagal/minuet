'use client';

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useRouter } from 'next/navigation';
import { KeyRound } from 'lucide-react';
import { notifyUser } from '@/lib/notify';

type Plan = { plan: 'beta' | 'active' | 'trial' | 'needed'; trial_days_left: number | null };

const WARNED_KEY = 'minuet.trialWarned';

/** One heads-up when two days are left and one when the trial ends, so nobody finds out from a failed recording. */
function warnOnce(plan: Plan, openSettings: () => void) {
  const stage = plan.plan === 'needed' ? 'ended' : plan.plan === 'trial' && (plan.trial_days_left ?? 99) <= 2 ? 'soon' : null;
  if (!stage) return;
  let warned: string | null = null;
  try {
    warned = window.localStorage.getItem(WARNED_KEY);
  } catch {
    return;
  }
  if (warned === stage || (warned === 'ended' && stage === 'soon')) return;
  try {
    window.localStorage.setItem(WARNED_KEY, stage);
  } catch {
    return;
  }
  const days = plan.trial_days_left ?? 0;
  void notifyUser('updates', stage === 'ended'
    ? { title: 'Your free trial has ended', body: 'New recordings and notes need a license key. Add it in Settings > General. Your meetings are all still here.', action: { label: 'Add key', onClick: openSettings }, duration: 30_000 }
    : { title: `Free trial: ${days} ${days === 1 ? 'day' : 'days'} left`, body: 'Add a license key in Settings > General so recording keeps working.', action: { label: 'Open', onClick: openSettings }, duration: 20_000 });
}

/** Sidebar line during the free trial (and after it), opening Settings > General where the plan lives. `compact` is
 * the icon-rail version, so a narrow window still shows it. */
export function TrialNotice({ compact = false }: { compact?: boolean }) {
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

  useEffect(() => {
    if (plan) warnOnce(plan, () => router.push('/settings?tab=general'));
  }, [plan, router]);

  if (!plan || (plan.plan !== 'trial' && plan.plan !== 'needed')) return null;
  const days = plan.trial_days_left ?? 0;
  const ended = plan.plan === 'needed';
  const label = ended ? 'Trial ended: get Minuet' : `Free trial: ${days} ${days === 1 ? 'day' : 'days'} left`;

  if (compact) {
    return (
      <button
        onClick={() => router.push('/settings?tab=general')}
        title={label}
        aria-label={label}
        className={`relative flex h-10 w-10 items-center justify-center rounded-full border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss ${
          ended ? 'border-moss bg-ink hover:bg-moss' : 'border-gray-200 bg-white hover:border-gray-300'
        }`}
      >
        <KeyRound className={`h-4 w-4 ${ended ? 'text-honey' : 'text-moss'}`} aria-hidden="true" />
        {ended && <span className="absolute right-0.5 top-0.5 h-2.5 w-2.5 rounded-full bg-[#D9483B] ring-2 ring-gray-50" aria-hidden="true" />}
      </button>
    );
  }

  return (
    <button
      onClick={() => router.push('/settings?tab=general')}
      className={`mt-2 flex w-full min-h-[36px] items-center justify-center gap-2 rounded-full border px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss ${
        ended ? 'border-moss bg-ink text-paper hover:bg-moss' : 'border-gray-200 bg-white text-ink hover:border-gray-300'
      }`}
    >
      <KeyRound className={`h-4 w-4 ${ended ? 'text-honey' : 'text-moss'}`} aria-hidden="true" />
      {label}
    </button>
  );
}
