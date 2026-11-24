import { invoke } from '@tauri-apps/api/core';

export type ModelLocation = { provider: string; model: string; local: boolean };

let cached: { at: number; value: ModelLocation } | null = null;

/** Where the summary model runs. Cached briefly because every AI call checks it. */
export async function getModelLocation(force = false): Promise<ModelLocation> {
  if (!force && cached && Date.now() - cached.at < 30_000) return cached.value;
  const value = await invoke<ModelLocation>('assistant_model_location');
  cached = { at: Date.now(), value };
  return value;
}

export function forgetModelLocation() {
  cached = null;
}

const PATTERNS: { name: string; pattern: RegExp; label: string }[] = [
  { name: 'email', pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, label: '[email]' },
  { name: 'ssn', pattern: /\b\d{3}-\d{2}-\d{4}\b/g, label: '[id number]' },
  { name: 'card', pattern: /\b(?:\d[ -]?){13,19}\b/g, label: '[card number]' },
  { name: 'phone', pattern: /(?:\+?\d{1,3}[ .-]?)?\(?\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}\b/g, label: '[phone]' },
  { name: 'long-number', pattern: /\b\d{9,}\b/g, label: '[number]' },
  { name: 'dob', pattern: /\b(?:DOB|date of birth)[:\s]+\S+/gi, label: '[date of birth]' },
];

/** Replaces emails, phone, card, ID and long account numbers with labels before text leaves the computer. */
export function redact(text: string): { text: string; count: number } {
  let count = 0;
  let out = text;
  for (const { pattern, label } of PATTERNS) {
    out = out.replace(pattern, () => {
      count += 1;
      return label;
    });
  }
  return { text: out, count };
}

/** Writes to the append-only activity log. Never throws. */
export async function audit(event: string, detail = ''): Promise<void> {
  try {
    await invoke('audit_record', { event, detail });
  } catch (error) {
    console.warn('Activity log write failed', error);
  }
}
