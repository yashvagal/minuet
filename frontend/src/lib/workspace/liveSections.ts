import { invoke } from '@tauri-apps/api/core';

import type { Transcript } from '@/types';
import { speakerDisplay, unnamedVoices } from '@/lib/speakers';
import { transcriptTurns, type SpellingEntry } from '@/lib/transcriptText';

/**
 * Reading the meeting while it records (built-in engine): every stretch of about 1,800 tokens gets its section
 * notes written in the background, so when the recording stops only the last stretch is left before the final
 * write-up. The notes are tied to the exact transcript text they cover (length and hash); if the saved transcript
 * reads differently (a voice was renamed, late lines arrived), they're simply not used.
 */

export type LiveSection = { count: number; prefixLen: number; prefixHash: string; notes: string };

const SECTION_CHARS = 7_200; // about 1,800 tokens
const KEEP_BACK = 3; // the newest few lines may still be reordered or joined
const STORE_PREFIX = 'liveSections:';

let sections: LiveSection[] = [];
let busy = false;
let session = 0;

export function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
}

function label(t: Transcript | undefined, voices: number): string | null {
  return t ? speakerDisplay(t.speaker, voices) : null;
}

/**
 * Where the next section should end: past enough new text, on a change of speaker (so the stretch's turns read
 * the same in the full transcript), and short of the newest lines. Null when there isn't enough yet.
 */
export function nextSectionEnd(transcripts: Transcript[], from: number): number | null {
  const voices = unnamedVoices(transcripts.map((t) => t.speaker)).length;
  const limit = transcripts.length - KEEP_BACK;
  let chars = 0;
  for (let i = from; i < limit; i++) {
    chars += transcripts[i].text.length + 1;
    if (chars >= SECTION_CHARS && label(transcripts[i + 1], voices) !== label(transcripts[i], voices)) return i + 1;
  }
  return null;
}

/** Called as the live transcript grows. Starts at most one section at a time. */
export async function liveSectionsTick(transcripts: Transcript[], dictionary: SpellingEntry[]): Promise<void> {
  if (busy) return;
  const from = sections.at(-1)?.count ?? 0;
  const end = nextSectionEnd(transcripts, from);
  if (end === null) return;
  const mine = session;
  busy = true;
  try {
    const slice = transcripts.slice(0, end);
    const text = transcriptTurns(slice.slice(from), dictionary, true);
    const notes = await invoke<string>('summary_live_section', { text, context: null });
    if (mine !== session || !notes.trim()) return;
    const prefix = transcriptTurns(slice, dictionary, true);
    sections = [...sections, { count: end, prefixLen: prefix.length, prefixHash: fnv1a(prefix), notes: notes.trim() }];
  } catch (error) {
    console.warn('Live section notes skipped:', error);
  } finally {
    busy = false;
  }
}

/** A new recording starts with nothing read yet. */
export function resetLiveSections() {
  session += 1;
  sections = [];
  busy = false;
}

/** When the recording is saved, keep what was read for that meeting's notes. */
export function adoptLiveSections(meetingId: string) {
  if (sections.length) {
    try {
      sessionStorage.setItem(STORE_PREFIX + meetingId, JSON.stringify(sections));
    } catch {
      /* without it the notes just read the whole transcript */
    }
  }
  resetLiveSections();
}

/**
 * The notes written during the meeting that still match the transcript about to be summarized, and how many
 * UTF-8 bytes of it they cover (the summary engine counts bytes). Null when none match.
 */
export function preparedFor(meetingId: string, fullText: string): { notes: string; bytes: number } | null {
  let saved: LiveSection[] = [];
  try {
    saved = JSON.parse(sessionStorage.getItem(STORE_PREFIX + meetingId) || '[]');
  } catch {
    return null;
  }
  for (let i = saved.length - 1; i >= 0; i--) {
    const s = saved[i];
    if (fullText.length > s.prefixLen && fullText[s.prefixLen] === '\n' && fnv1a(fullText.slice(0, s.prefixLen)) === s.prefixHash) {
      return {
        notes: saved.slice(0, i + 1).map((x) => x.notes).join('\n---\n'),
        bytes: new TextEncoder().encode(fullText.slice(0, s.prefixLen + 1)).length,
      };
    }
  }
  return null;
}

export function forgetPrepared(meetingId: string) {
  try {
    sessionStorage.removeItem(STORE_PREFIX + meetingId);
  } catch {
    /* ignore */
  }
}
