'use client';

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { Cpu, Gauge, Loader2, MonitorCog } from 'lucide-react';

type Mode = 'auto' | 'gpu' | 'cpu';
type Engine = 'gpu' | 'cpu';

interface EngineStatus {
  mode: Mode;
  active: Engine;
  gpu_available: boolean;
  gpu_downloading?: boolean;
  pending_test: boolean;
  gpu_name: string | null;
  gpu_secs: number | null;
  cpu_secs: number | null;
  note: string | null;
  tested_at: string | null;
}

const OPTIONS: { value: Mode; label: string; hint: string }[] = [
  { value: 'auto', label: 'Automatic', hint: 'Minuet tests both and uses the faster one' },
  { value: 'gpu', label: 'Graphics card', hint: 'Always use the graphics card' },
  { value: 'cpu', label: 'Processor', hint: 'Always use the processor' },
];

function engineLabel(engine: Engine, gpuName: string | null) {
  if (engine === 'cpu') return 'the processor';
  return gpuName ? `the graphics card (${gpuName})` : 'the graphics card';
}

/** Settings > Summaries: where the built-in AI writes notes. Hidden where there's no graphics card engine to use
 * or download (Mac, where Metal is always used). */
export function SummaryEngineSettings() {
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);

  useEffect(() => {
    invoke<EngineStatus>('summary_engine_get')
      .then(setStatus)
      .catch(() => setStatus(null));
  }, []);

  if (!status || !status.gpu_available) return null;

  const choose = async (mode: Mode) => {
    if (mode === status.mode || busy) return;
    setBusy('save');
    try {
      setStatus(await invoke<EngineStatus>('summary_engine_set', { mode }));
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    setBusy('test');
    try {
      const next = await invoke<EngineStatus>('summary_engine_test');
      setStatus(next);
      toast.success(`Summaries will run on ${engineLabel(next.active, next.gpu_name)}.`);
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy(null);
    }
  };

  const timing =
    status.gpu_secs != null && status.cpu_secs != null
      ? `Last test: graphics card ${status.gpu_secs.toFixed(1)}s, processor ${status.cpu_secs.toFixed(1)}s.`
      : null;

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-[15px] font-semibold leading-6 text-ink">Where summaries run</h3>
          <p className="mt-0.5 text-sm leading-6 text-gray-600">
            {status.gpu_downloading
              ? 'Getting the graphics card engine (about 10 MB). Minuet then tests which option is faster.'
              : status.pending_test
              ? 'Minuet runs a short speed test with your first summary, then keeps the faster option.'
              : `Summaries run on ${engineLabel(status.active, status.gpu_name)}.`}
          </p>
        </div>
      </div>

      <div role="radiogroup" aria-label="Where summaries run" className="mt-4 grid gap-2 sm:grid-cols-3">
        {OPTIONS.map((option) => {
          const selected = status.mode === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={busy !== null}
              onClick={() => choose(option.value)}
              className={`rounded-xl border px-4 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 ${
                selected ? 'border-moss bg-sage text-ink' : 'border-gray-200 bg-white text-gray-800 hover:bg-gray-50'
              }`}
            >
              <span className="flex items-center gap-2 text-sm font-semibold">
                {option.value === 'auto' && <Gauge className="h-4 w-4" aria-hidden="true" />}
                {option.value === 'gpu' && <MonitorCog className="h-4 w-4" aria-hidden="true" />}
                {option.value === 'cpu' && <Cpu className="h-4 w-4" aria-hidden="true" />}
                {option.label}
              </span>
              <span className="mt-0.5 block text-xs text-gray-600">{option.hint}</span>
            </button>
          );
        })}
      </div>

      {(status.note || timing) && (
        <p className="mt-4 text-sm text-gray-600">
          {status.note} {timing}
        </p>
      )}

      <button
        type="button"
        onClick={test}
        disabled={busy !== null}
        className="mt-4 inline-flex h-9 items-center gap-2 rounded-full border border-gray-300 px-4 text-sm font-medium text-ink hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss disabled:cursor-not-allowed disabled:opacity-60"
      >
        {busy === 'test' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
        {busy === 'test' ? 'Testing, about a minute...' : status.pending_test ? 'Run the speed test now' : 'Test again'}
      </button>
    </div>
  );
}
