import { invoke } from '@tauri-apps/api/core';
import { readWorkspace, writeWorkspace, type Snapshot } from './store';

/** Captures the screen now and adds the picture to the meeting being recorded. */
export async function takeSnapshot(): Promise<Snapshot> {
  const shot = await invoke<Snapshot>('snapshot_capture');
  const current = readWorkspace('liveNotes');
  await writeWorkspace('liveNotes', {
    text: current?.text ?? '',
    startedAt: current?.startedAt ?? new Date().toISOString(),
    snapshots: [...(current?.snapshots ?? []), shot],
  });
  return shot;
}
