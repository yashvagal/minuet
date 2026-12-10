// Rondo live captions: the link from Rondo is read and kept by the Rust side (its key never reaches this page).
import { invoke } from '@tauri-apps/api/core';
import { readWorkspace } from '@/lib/workspace/store';
import type { TapCaptionEvent } from './rondoCaptions';
export { mergeCaption } from './rondoCaptions';
export type { TapCaptionEvent };

export interface TapSummary {
  title: string;
  room: string;
}

export interface TapSpeaker {
  index: number;
  pid: string;
  name: string;
}

export interface TapLine {
  index: number;
  name: string;
  text: string;
  start: number;
  end: number;
  at: string;
}

export interface TapStatus {
  active: boolean;
  state: string;
  title: string;
  room: string;
  speakers: TapSpeaker[];
  lines: TapLine[];
  dropped_secs: number;
}

export interface TapStateEvent {
  state: 'connecting' | 'live' | 'reconnecting' | 'saving' | 'ended' | 'error';
  message?: string | null;
  speakers?: TapSpeaker[];
  title?: string;
}

/** About 690 MB of Rondo's free monthly video allowance per speaker per hour (16 kHz audio from the SFU). */
export const MB_PER_SPEAKER_HOUR = 690;

export const tapPending = () => invoke<TapSummary | null>('rondo_tap_pending');
export const tapPrepare = (text: string) => invoke<TapSummary>('rondo_tap_prepare', { text });
export const tapCancel = () => invoke<void>('rondo_tap_cancel');
export const tapStatus = () => invoke<TapStatus>('rondo_tap_status');
export const tapStop = () => invoke<void>('rondo_tap_stop');

export function tapStart() {
  const name = readWorkspace('profile')?.name?.trim() || null;
  return invoke<TapSummary>('rondo_tap_start', { myName: name });
}

