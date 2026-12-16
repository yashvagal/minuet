'use client';

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export interface ScreensStatus {
  sharing: boolean;
  who: string | null;
  app: string | null;
  caught: number;
  catching: boolean;
}

const EMPTY: ScreensStatus = { sharing: false, who: null, app: null, caught: 0, catching: false };

/** Whether someone in the call is sharing a screen, and how many screens Minuet has kept (from the screen catcher). */
export function useScreensStatus(): ScreensStatus {
  const [status, setStatus] = useState<ScreensStatus>(EMPTY);
  useEffect(() => {
    let alive = true;
    invoke<ScreensStatus>('screens_status').then((s) => alive && setStatus(s)).catch(() => undefined);
    const off = listen<ScreensStatus>('screens-status', (e) => setStatus(e.payload));
    return () => {
      alive = false;
      void off.then((f) => f());
    };
  }, []);
  return status;
}

/** "Priya is sharing in Zoom", "You're sharing your screen", or null. */
export function sharingLabel(status: ScreensStatus): string | null {
  if (!status.sharing) return null;
  if (status.who === 'You') return "You're sharing your screen";
  const who = status.who || 'Someone';
  return status.app && status.app !== 'the call' ? `${who} is sharing in ${status.app}` : `${who} is sharing`;
}
