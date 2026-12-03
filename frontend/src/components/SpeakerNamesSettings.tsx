'use client';

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/switch';

type Status = { enabled: boolean; model_ready: boolean; downloading: boolean; model_mb: number };

/** Settings > Transcription: tell the voices on a call apart, so the transcript says Speaker 1, Speaker 2. */
export function SpeakerNamesSettings() {
  const [status, setStatus] = useState<Status | null>(null);
  const [percent, setPercent] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    invoke<Status>('speaker_names_get').then(setStatus).catch(() => setStatus(null));
    const unlisten = listen<number>('speaker-model-progress', (e) => setPercent(e.payload));
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, []);

  const change = async (enabled: boolean) => {
    setBusy(true);
    try {
      setStatus(await invoke<Status>('speaker_names_set', { enabled }));
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy(false);
    }
  };

  const download = async () => {
    setBusy(true);
    setPercent(0);
    try {
      setStatus(await invoke<Status>('speaker_names_download'));
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy(false);
      setPercent(null);
    }
  };

  const downloading = status?.downloading || percent !== null;
  let state: string;
  if (!status) state = '';
  else if (!status.enabled) state = 'Off. Everyone on the call shows as Them.';
  else if (status.model_ready) state = 'Ready. Works on new recordings.';
  else if (downloading) state = `Getting the voice model${percent !== null ? ` (${percent}%)` : ''}...`;
  else state = `Needs a one-time ${status.model_mb} MB download.`;

  return (
    <div className="mt-4 max-w-3xl rounded-xl border border-gray-200 bg-white p-5">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-ink">Tell speakers apart</p>
          <p className="text-sm text-gray-600">
            Labels the people on the call as Speaker 1, Speaker 2 and so on, and lets you name them from the invite.
            One-on-ones get the other person&apos;s name on their own. It all runs on this computer, and no voice
            fingerprints are kept after a recording ends.
          </p>
        </div>
        <Switch
          checked={status?.enabled ?? false}
          disabled={!status || busy}
          onCheckedChange={change}
          aria-label="Tell speakers apart"
          className="shrink-0"
        />
      </div>
      {status && (
        <div className="mt-3 flex items-center justify-between gap-4">
          <p className="text-sm text-gray-600" aria-live="polite">{state}</p>
          {status.enabled && !status.model_ready && (
            <button
              type="button"
              onClick={download}
              disabled={busy || downloading}
              className="shrink-0 rounded-md border border-gray-200 px-3 py-1.5 text-sm text-gray-800 hover:bg-gray-50 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              {downloading ? 'Downloading' : 'Download now'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
