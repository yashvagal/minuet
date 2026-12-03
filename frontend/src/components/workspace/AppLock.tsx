'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Lock } from 'lucide-react';
import { loadWorkspace, readWorkspace, subscribeWorkspace } from '@/lib/workspace/store';
import { lockMethods, lockName } from '@/lib/platform';

type UnlockResult = { unlocked: boolean; message: string | null };

export async function verifyUser(): Promise<UnlockResult> {
  try {
    return await invoke<UnlockResult>('security_unlock');
  } catch (error) {
    return { unlocked: false, message: String(error) };
  }
}

/** Covers the app until Windows Hello (or Touch ID on a Mac) confirms it's you, at launch and after idle time. Off unless turned on in Privacy. */
export function AppLock() {
  // Starts covered so nothing shows before the setting has loaded.
  const [state, setState] = useState<'checking' | 'locked' | 'open'>('checking');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lastActive = useRef(Date.now());
  const asked = useRef(false);

  const unlock = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    const result = await verifyUser();
    setBusy(false);
    if (result.unlocked) {
      lastActive.current = Date.now();
      setState('open');
    } else {
      setMessage(result.message ?? 'Not verified. Try again.');
    }
  }, [busy]);

  useEffect(() => {
    let cancelled = false;
    loadWorkspace().then(() => {
      if (cancelled) return;
      const enabled = Boolean(readWorkspace('privacy').appLock);
      setState(enabled ? 'locked' : 'open');
    });
    const unsubscribe = subscribeWorkspace('privacy', () => {
      if (!readWorkspace('privacy').appLock) setState('open');
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (state === 'locked' && !asked.current) {
      asked.current = true;
      void unlock();
    }
    if (state === 'open') asked.current = false;
  }, [state, unlock]);

  useEffect(() => {
    const touch = () => {
      lastActive.current = Date.now();
    };
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const;
    events.forEach((name) => window.addEventListener(name, touch, { passive: true }));
    const timer = window.setInterval(() => {
      const privacy = readWorkspace('privacy');
      if (!privacy.appLock) return;
      const limit = (privacy.lockAfterMinutes ?? 15) * 60_000;
      if (limit > 0 && Date.now() - lastActive.current > limit) setState((s) => (s === 'open' ? 'locked' : s));
    }, 20_000);
    return () => {
      events.forEach((name) => window.removeEventListener(name, touch));
      window.clearInterval(timer);
    };
  }, []);

  if (state === 'open') return null;

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-paper" role="dialog" aria-modal="true" aria-label="Minuet is locked">
      {state === 'locked' && (
        <div className="flex max-w-sm flex-col items-center gap-5 px-6 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-sage">
            <Lock className="h-6 w-6 text-moss" />
          </div>
          <div>
            <h1 className="font-display text-2xl font-bold tracking-[-0.02em] text-ink">Minuet is locked</h1>
            <p className="mt-2 text-sm text-gray-600">Confirm it&apos;s you with {lockMethods()}. Recording keeps going while locked.</p>
          </div>
          <button
            onClick={() => void unlock()}
            disabled={busy}
            autoFocus
            className="rounded-full bg-ink px-6 py-2.5 text-sm font-medium text-paper transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss focus-visible:ring-offset-2 disabled:opacity-60"
          >
            {busy ? `Waiting for ${lockName()}...` : 'Unlock'}
          </button>
          {message && <p className="text-sm text-red-700" role="alert">{message}</p>}
        </div>
      )}
    </div>
  );
}
