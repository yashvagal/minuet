import type { Transcript } from '@/types';
import { speakerDisplay, unnamedVoices } from './speakers';

export type SpellingEntry = { term: string; sounds_like: string[] };

function clock(seconds: number | undefined, fallback: string): string {
  if (seconds === undefined) return fallback;
  const total = Math.floor(seconds);
  return `[${Math.floor(total / 60).toString().padStart(2, '0')}:${(total % 60).toString().padStart(2, '0')}]`;
}

function speakerLabel(speaker: string | undefined, voiceCount: number): string | null {
  return speakerDisplay(speaker, voiceCount);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Same rules as the dictation dictionary: each "sounds like" variant and any wrong capitalization becomes the term. */
export function applySpellings(text: string, dictionary: SpellingEntry[]): string {
  let out = text;
  for (const entry of dictionary) {
    const term = entry.term.trim();
    if (!term) continue;
    const variants = [...entry.sounds_like.map((s) => s.trim()).filter(Boolean), term];
    for (const variant of variants) {
      out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(variant)}(?![\\p{L}\\p{N}])`, 'giu'), term);
    }
  }
  return out;
}

const FILLERS = /(?<![\p{L}\p{N}'])(?:mm-?hmm|uh-huh|uhm+|um+|uh+|erm*|hmm+)(?![\p{L}\p{N}'])[,.]?\s*/giu;
const REPEATS = /(?<![\p{L}\p{N}])([\p{L}']+)(?:[ ,]+\1)+(?![\p{L}\p{N}])/giu;

/** Sounds that carry no meaning ("um", "uh") and stuttered repeats ("the the"), for a shorter prompt. */
export function dropFillers(text: string): string {
  return text
    .replace(FILLERS, '')
    .replace(REPEATS, '$1')
    .replace(/\s+([,.?!])/g, '$1')
    .replace(/^[,.\s]+/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function minuteOf(clockLabel: string): number | null {
  const m = /^\[(\d+):(\d{2})\]$/.exec(clockLabel);
  return m ? Number(m[1]) : null;
}

/**
 * One line per speaker turn: consecutive segments from the same side are joined, each turn starts with
 * its time and Me or Them. Meetings recorded before speaker labels existed keep one line per segment.
 * `compact` (for the notes model) drops filler sounds and stutters and keeps a time only every 5 minutes, so the
 * model has less to read without losing anything the notes use.
 */
export function transcriptTurns(transcripts: Transcript[], dictionary: SpellingEntry[] = [], compact = false): string {
  const lines: string[] = [];
  let current: { label: string | null; start: string; parts: string[] } | null = null;
  let lastStampMinute = -Infinity;
  const flush = () => {
    if (!current) return;
    let text = applySpellings(current.parts.join(' ').replace(/\s+/g, ' ').trim(), dictionary);
    if (compact) text = dropFillers(text);
    if (!text) return;
    let stamp = current.start;
    if (compact) {
      const minute = minuteOf(current.start);
      if (minute !== null && minute - lastStampMinute < 5) stamp = '';
      else if (minute !== null) lastStampMinute = minute;
    }
    lines.push(`${stamp ? `${stamp} ` : ''}${current.label ? `${current.label}: ` : ''}${text}`);
  };
  const voiceCount = unnamedVoices(transcripts.map((t) => t.speaker)).length;
  for (const t of transcripts) {
    const label = speakerLabel(t.speaker, voiceCount);
    if (current && label !== null && label === current.label) {
      current.parts.push(t.text);
      continue;
    }
    flush();
    current = { label, start: clock(t.audio_start_time, t.timestamp), parts: [t.text] };
  }
  flush();
  return lines.join('\n');
}
