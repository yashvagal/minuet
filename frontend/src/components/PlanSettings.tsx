'use client';

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { CheckCircle2, ExternalLink, Loader2 } from 'lucide-react';

import { Input } from '@/components/ui/input';
import { SettingsCard, primaryButtonClass, secondaryButtonClass } from '@/components/settings/SettingsUI';
import { openExternal } from '@/components/workspace/CalendarConnect';

type LicenseStatus = {
  plan: 'beta' | 'active' | 'trial' | 'needed';
  trial_days_left: number | null;
  trial_ends_at: number | null;
  paid_plan_on: boolean;
  keys_available: boolean;
  checkout_url: string;
  display_key: string | null;
  email: string | null;
  expires_at: string | null;
  checked_at: number | null;
};

/** Settings > General: the free trial, buying Minuet through Polar, and the license key from that purchase. */
export function PlanSettings() {
  const [status, setStatus] = useState<LicenseStatus | null>(null);
  const [key, setKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState<'add' | 'remove' | null>(null);

  useEffect(() => {
    invoke<LicenseStatus>('license_refresh', { force: false })
      .then(setStatus)
      .catch(() => invoke<LicenseStatus>('license_status').then(setStatus).catch(() => setStatus(null)));
  }, []);

  if (!status) return null;

  const add = async () => {
    setBusy('add');
    try {
      setStatus(await invoke<LicenseStatus>('license_activate', { key }));
      setKey('');
      toast.success('License added', { description: 'Thanks for supporting Minuet.' });
    } catch (error) {
      toast.error("Couldn't add that key", { description: String(error) });
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setBusy('remove');
    try {
      setStatus(await invoke<LicenseStatus>('license_remove'));
      toast.success('License removed from this computer');
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy(null);
    }
  };

  if (status.plan === 'active') {
    const until = status.expires_at ? new Date(status.expires_at).toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' }) : null;
    return (
      <SettingsCard title="Your plan" description="Minuet, paid through Polar for StudiUp, LLC.">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm text-ink">
            <CheckCircle2 className="h-4 w-4 text-moss" aria-hidden="true" />
            Licensed{status.email ? ` to ${status.email}` : ''}{status.display_key ? ` (${status.display_key})` : ''}
            {until ? `, renews or ends ${until}` : ''}
          </p>
          <button onClick={() => void remove()} disabled={busy !== null} className={secondaryButtonClass}>
            {busy === 'remove' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            Remove from this computer
          </button>
        </div>
      </SettingsCard>
    );
  }

  const keyForm = (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (key.trim()) void add();
      }}
    >
      <label htmlFor="license-key" className="text-sm font-medium text-ink">License key</label>
      <div className="flex gap-2">
        <Input id="license-key" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} placeholder="From your purchase email" />
        <button type="submit" disabled={!key.trim() || busy !== null} className={primaryButtonClass}>
          {busy === 'add' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {busy === 'add' ? 'Checking' : 'Add'}
        </button>
      </div>
    </form>
  );

  if (status.plan === 'trial') {
    const days = status.trial_days_left ?? 0;
    const ends = status.trial_ends_at ? new Date(status.trial_ends_at * 1000).toLocaleDateString([], { month: 'long', day: 'numeric' }) : null;
    return (
      <SettingsCard
        title={`Free trial · ${days} ${days === 1 ? 'day' : 'days'} left`}
        description={`Everything is unlocked until ${ends ?? 'the trial ends'}. After that, Minuet is $10 a month or $96 a year. Your meetings stay yours either way.`}
      >
        <div className="space-y-4">
          <button type="button" onClick={() => void openExternal(status.checkout_url)} className={primaryButtonClass}>
            Get Minuet <ExternalLink className="h-4 w-4" aria-hidden="true" />
          </button>
          {keyForm}
        </div>
      </SettingsCard>
    );
  }

  if (status.plan === 'needed') {
    return (
      <SettingsCard
        title="Your free trial has ended"
        description="Minuet is $10 a month or $96 a year. New recordings, imports and notes need a license key; every meeting you already have stays readable and exportable."
      >
        <div className="space-y-4">
          <button type="button" onClick={() => void openExternal(status.checkout_url)} className={primaryButtonClass}>
            Get Minuet <ExternalLink className="h-4 w-4" aria-hidden="true" />
          </button>
          {keyForm}
        </div>
      </SettingsCard>
    );
  }

  return (
    <SettingsCard title="Your plan" description="Minuet is free during the beta, with everything unlocked. Beta testers hear about the paid plan before it starts.">
      {status.keys_available &&
        (showKey ? (
          keyForm
        ) : (
          <button type="button" onClick={() => setShowKey(true)} className="text-sm text-gray-600 underline underline-offset-2 hover:text-ink">
            Have a license key?
          </button>
        ))}
    </SettingsCard>
  );
}
