'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { RotateCcw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { PageShell } from '@/components/workspace/PageShell';
import { useSidebar } from '@/components/Sidebar/SidebarProvider';
import { forgetMeetings } from '@/lib/workspace/store';

type DeletedMeeting = { id: string; title: string; created_at: string; deleted_at: string };

const KEEP_DAYS = 30;

function daysLeft(deletedAt: string): number {
  const gone = new Date(deletedAt).getTime() + KEEP_DAYS * 86_400_000;
  return Math.max(0, Math.ceil((gone - Date.now()) / 86_400_000));
}

export default function RecentlyDeletedPage() {
  const { refetchMeetings } = useSidebar();
  const [items, setItems] = useState<DeletedMeeting[] | null>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false);

  const load = useCallback(async () => {
    try {
      setItems(await invoke<DeletedMeeting[]>('api_list_deleted_meetings'));
    } catch (e) {
      toast.error(`Couldn't load Recently deleted: ${e}`);
      setItems([]);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const restore = async (item: DeletedMeeting) => {
    try {
      await invoke('api_restore_meeting', { meetingId: item.id });
      toast.success(`Restored "${item.title}"`);
      await Promise.all([load(), refetchMeetings()]);
    } catch (e) {
      toast.error(String(e));
    }
  };

  const erase = async (item: DeletedMeeting) => {
    try {
      await invoke('api_delete_meeting_forever', { meetingId: item.id });
      await forgetMeetings([item.id]);
      toast.success(`Erased "${item.title}"`);
      await load();
    } catch (e) {
      toast.error(String(e));
    }
  };

  const empty = async () => {
    try {
      const erased = await invoke<string[]>('api_empty_recently_deleted');
      await forgetMeetings(erased);
      const count = erased.length;
      toast.success(`Erased ${count} ${count === 1 ? 'meeting' : 'meetings'}`);
      setConfirmEmpty(false);
      await load();
    } catch (e) {
      toast.error(String(e));
    }
  };

  return (
    <PageShell
      title="Recently deleted"
      description={`Deleted meetings wait here for ${KEEP_DAYS} days with their transcript, notes, snapshots and summary, then are erased for good.`}
      actions={
        items && items.length > 0 ? (
          confirmEmpty ? (
            <div className="flex items-center gap-2">
              <button onClick={() => setConfirmEmpty(false)} className="rounded-full border border-gray-200 px-4 py-2 text-sm hover:border-gray-300">
                Cancel
              </button>
              <button onClick={empty} className="rounded-full bg-red-700 px-4 py-2 text-sm font-medium text-white hover:bg-red-800">
                Erase {items.length} now
              </button>
            </div>
          ) : (
            <button onClick={() => setConfirmEmpty(true)} className="shrink-0 rounded-full border border-gray-200 px-4 py-2 text-sm hover:border-gray-300">
              Empty
            </button>
          )
        ) : null
      }
    >
      {items === null ? (
        <p className="text-sm text-gray-500">Loading...</p>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-gray-300 px-6 py-12 text-center">
          <Trash2 className="mx-auto h-6 w-6 text-gray-400" />
          <p className="mt-3 text-sm text-gray-600">Nothing here. Meetings you delete can be restored from this page for {KEEP_DAYS} days.</p>
        </div>
      ) : (
        <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
          {items.map((item) => {
            const left = daysLeft(item.deleted_at);
            return (
              <li key={item.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-ink">{item.title || 'Untitled meeting'}</p>
                  <p className="text-xs text-gray-500">
                    Recorded {new Date(item.created_at).toLocaleDateString()} · erased {left === 0 ? 'today' : `in ${left} ${left === 1 ? 'day' : 'days'}`}
                  </p>
                </div>
                <button
                  onClick={() => restore(item)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 px-3 py-1.5 text-sm hover:border-gray-300"
                >
                  <RotateCcw className="h-3.5 w-3.5" /> Restore
                </button>
                <button
                  onClick={() => erase(item)}
                  aria-label={`Erase ${item.title} now`}
                  className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm text-red-700 hover:bg-red-50"
                >
                  Erase now
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </PageShell>
  );
}
