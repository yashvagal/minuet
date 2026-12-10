// Where this copy came from. The Microsoft Store copy is updated by the Store, so it never checks
// downloads.studiko.app or shows update buttons (Store policy).
import { invoke } from '@tauri-apps/api/core';

export type Distribution = 'store' | 'direct';

let cached: Promise<Distribution> | null = null;

export function getDistribution(): Promise<Distribution> {
  cached ??= invoke<Distribution>('app_distribution').catch(() => 'direct' as Distribution);
  return cached;
}

export const STORE_UPDATES_NOTE = 'The Microsoft Store keeps Minuet up to date.';
