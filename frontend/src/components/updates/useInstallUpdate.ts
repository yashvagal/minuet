'use client';

import { useCallback, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { updateService, type UpdateProgress } from '@/services/updateService';

export type InstallState = 'idle' | 'downloading' | 'restarting' | 'error';

/** Install the ready update and restart, refusing while a recording is running (a restart would end it). */
export function useInstallUpdate(version: string | null) {
  const [state, setState] = useState<InstallState>('idle');
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failures, setFailures] = useState(0);

  const install = useCallback(async () => {
    try {
      if (await invoke<boolean>('is_recording')) {
        setError('Minuet is recording. Stop the recording first, then update.');
        setState('error');
        return;
      }
    } catch {
      // older builds without the command: carry on
    }
    setError(null);
    const ready = !!version && updateService.getReadyVersion() === version;
    setState(ready ? 'restarting' : 'downloading');
    if (!ready) setProgress({ downloaded: 0, total: 0, percentage: 0 });
    try {
      await updateService.installAndRestart((p) => setProgress(p));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setFailures((n) => n + 1);
      setState('error');
    }
  }, [version]);

  return { state, progress, error, failures, install };
}
