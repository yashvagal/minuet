'use client';

import { invoke } from '@tauri-apps/api/core';
import { SnapshotStrip } from '@/components/workspace/SnapshotStrip';
import { updateWorkspace, useWorkspace } from '@/lib/workspace/store';

export function useMeetingScreens(meetingId: string) {
  const [all] = useWorkspace('snapshots');
  return all[meetingId] ?? [];
}

function remove(meetingId: string, id: string) {
  void invoke('snapshot_delete', { id }).catch(() => undefined);
  void updateWorkspace('snapshots', (all) => ({ ...all, [meetingId]: (all[meetingId] ?? []).filter((s) => s.id !== id) }));
}

/** The screens caught during a meeting: a row under the title, or a wrapped grid in the Screens tab. */
export function MeetingScreens({ meetingId, wrap = false }: { meetingId: string; wrap?: boolean }) {
  const shots = useMeetingScreens(meetingId);
  if (!shots.length) return null;
  return (
    <div className="flex min-w-0 items-center gap-3">
      {!wrap && <span className="flex-none text-sm font-semibold text-gray-700">{shots.length === 1 ? '1 screen' : `${shots.length} screens`}</span>}
      <SnapshotStrip shots={shots} wrap={wrap} onDelete={(id) => remove(meetingId, id)} className="min-w-0" />
    </div>
  );
}
