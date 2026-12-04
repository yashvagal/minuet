'use client';

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { CheckCircle2, Download, Loader2 } from 'lucide-react';

import { Switch } from '@/components/ui/switch';
import { SettingRow, SettingsCard, secondaryButtonClass } from '@/components/settings/SettingsUI';
import { useWorkspace } from '@/lib/workspace/store';

interface SpeedStatus {
  slow: boolean;
  fast_model: string;
  fast_model_ready: boolean;
  cpu_secs: number | null;
  gpu_secs: number | null;
}

/** Settings > Summary: what makes notes written on this computer come faster. */
export function LocalSpeedSettings() {
  const [liveReading, setLiveReading] = useWorkspace('liveReading');
  const [status, setStatus] = useState<SpeedStatus | null>(null);
  const [downloading, setDownloading] = useState(false);

  const refresh = () =>
    invoke<SpeedStatus>('summary_engine_get')
      .then(setStatus)
      .catch(() => setStatus(null));

  useEffect(() => {
    void refresh();
  }, []);

  const download = async () => {
    if (!status) return;
    setDownloading(true);
    try {
      await invoke('builtin_ai_download_model', { modelName: status.fast_model });
      toast.success('Fast model ready', { description: 'Section notes now use it on this PC.' });
      await refresh();
    } catch (error) {
      toast.error("Couldn't download the fast model", { description: String(error) });
    } finally {
      setDownloading(false);
    }
  };

  const testSecs = status ? [status.cpu_secs, status.gpu_secs].filter((n): n is number => n != null) : [];
  const best = testSecs.length ? Math.min(...testSecs) : null;

  return (
    <SettingsCard title="Faster notes on this computer" description="Only matters when notes are written here instead of in the cloud.">
      <SettingRow
        title="Read the meeting while it records"
        description="Writes notes on each stretch of the meeting in the background, so when you stop only the last few minutes are left. Uses some processor time during calls."
        control={<Switch checked={liveReading !== false} onCheckedChange={(on) => void setLiveReading(on)} aria-label="Read the meeting while it records" />}
      />
      {status?.slow && (
        <SettingRow
          title="Use a faster model for each section"
          description={`The speed test took ${best != null ? `${Math.round(best)} seconds` : 'a long time'} on this PC, so local notes are slow. A small model (Gemma 3 1B, about 1 GB) writes the notes on each section; the final notes still use your chosen model.`}
          control={
            status.fast_model_ready ? (
              <span className="inline-flex items-center gap-1.5 text-sm text-moss">
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> In use
              </span>
            ) : (
              <button onClick={() => void download()} disabled={downloading} className={secondaryButtonClass}>
                {downloading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Download className="h-4 w-4" aria-hidden="true" />}
                {downloading ? 'Downloading' : 'Download'}
              </button>
            )
          }
        />
      )}
    </SettingsCard>
  );
}
