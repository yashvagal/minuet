"use client";

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Timer } from 'lucide-react';

type SummaryRun = {
  seconds: number;
  parts: number;
  engine: 'gpu' | 'cpu' | 'apple_gpu' | 'ollama' | 'cloud' | null;
  chip: string | null;
  provider: string | null;
  model: string | null;
};

const PROVIDERS: Record<string, string> = { 'minuet-cloud': 'your Cloudflare account', claude: 'Claude', openai: 'OpenAI', groq: 'Groq', openrouter: 'OpenRouter', 'custom-openai': 'your custom server' };

export function duration(seconds: number): string {
  const s = Math.max(1, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return rest ? `${m} min ${rest} s` : `${m} min`;
}

export function where(run: SummaryRun): string | null {
  switch (run.engine) {
    case 'gpu':
      return run.chip ? `the graphics card (${run.chip})` : 'the graphics card';
    case 'cpu':
      return 'the processor';
    case 'apple_gpu':
      return "this Mac's graphics";
    case 'ollama':
      return 'Ollama';
    case 'cloud':
      return PROVIDERS[run.provider ?? ''] ?? 'a cloud model';
    default:
      return null;
  }
}

/** Small line under the notes: how long they took and what wrote them. */
export function SummaryRunLine({ meetingId, status }: { meetingId: string; status: string }) {
  const [run, setRun] = useState<SummaryRun | null>(null);

  useEffect(() => {
    if (status !== 'completed' && status !== 'idle') return;
    let live = true;
    invoke<SummaryRun | null>('summary_run_info', { meetingId })
      .then((r) => live && setRun(r))
      .catch(() => live && setRun(null));
    return () => {
      live = false;
    };
  }, [meetingId, status]);

  if (!run || !Number.isFinite(run.seconds)) return null;
  const place = where(run);
  const slow = run.engine === 'cpu' && run.seconds > 180;
  return (
    <p className="mt-6 flex flex-wrap items-center gap-x-1.5 gap-y-1 border-t border-gray-100 pt-3 text-xs text-gray-500">
      <Timer className="h-3.5 w-3.5" aria-hidden />
      <span>
        Written in {duration(run.seconds)}
        {run.parts > 1 ? ` in ${run.parts} parts` : ''}
        {place ? ` on ${place}` : ''}
      </span>
      {run.model && <span>· {run.model}</span>}
      {slow && <span>· A graphics card may be faster: Settings &gt; Summary</span>}
    </p>
  );
}
