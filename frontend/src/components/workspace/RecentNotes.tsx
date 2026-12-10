'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { invoke } from '@tauri-apps/api/core';
import { CircleCheck, Link2, Users } from 'lucide-react';
import { dayLabel } from '@/lib/workspace/calendar';
import { useWorkspace } from '@/lib/workspace/store';

type MeetingRow = { id: string; title: string; created_at: string };

/** Past notes on the home screen, newest first and grouped by day, so the last call is one click away. */
export function RecentNotes({ limit = 8 }: { limit?: number }) {
  const router = useRouter();
  const [rows, setRows] = useState<MeetingRow[] | null>(null);
  const [links] = useWorkspace('meetingLinks');
  const [items] = useWorkspace('actionItems');
  const [shared] = useWorkspace('sharedLinks');

  useEffect(() => {
    let cancelled = false;
    invoke<MeetingRow[]>('api_get_meetings')
      .then((list) => {
        if (cancelled) return;
        const sorted = [...(list ?? [])]
          .filter((m) => m && m.id)
          .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
        setRows(sorted.slice(0, limit));
      })
      .catch(() => !cancelled && setRows([]));
    return () => {
      cancelled = true;
    };
  }, [limit]);

  if (!rows || rows.length === 0) return null;

  const openByMeeting = new Map<string, number>();
  for (const item of items) if (!item.done) openByMeeting.set(item.meetingId, (openByMeeting.get(item.meetingId) ?? 0) + 1);

  const now = Date.now();
  const groups: { label: string; rows: MeetingRow[] }[] = [];
  for (const row of rows) {
    const label = dayLabel(links[row.id]?.start ?? row.created_at, now);
    const group = groups.find((g) => g.label === label);
    if (group) group.rows.push(row);
    else groups.push({ label, rows: [row] });
  }

  return (
    <section className="mt-6" aria-labelledby="recent-notes-title">
      <h2 id="recent-notes-title" className="px-1 text-sm font-semibold text-gray-900">
        Recent notes
      </h2>
      {groups.map((group) => (
        <div key={group.label}>
          <p className="px-1 pb-1 pt-4 text-xs font-medium text-gray-500">{group.label}</p>
          <ul className="divide-y divide-gray-100 overflow-hidden rounded-xl border border-gray-200 bg-white">
            {group.rows.map((row) => {
              const link = links[row.id];
              const when = new Date(link?.start ?? row.created_at);
              const people = (link?.attendees ?? []).filter((a) => !a.self).map((a) => a.name || a.email.split('@')[0]);
              const open = openByMeeting.get(row.id) ?? 0;
              return (
                <li key={row.id}>
                  <button
                    type="button"
                    onClick={() => router.push(`/meeting-details?id=${encodeURIComponent(row.id)}`)}
                    className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-moss"
                  >
                    <span className="w-16 shrink-0 text-xs tabular-nums text-gray-500">
                      {Number.isNaN(when.getTime()) ? '' : when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-gray-900">{row.title || 'Untitled meeting'}</span>
                      {people.length > 0 && (
                        <span className="mt-0.5 flex items-center gap-1 truncate text-xs text-gray-500">
                          <Users className="h-3 w-3 shrink-0" aria-hidden="true" />
                          {people.length > 3 ? `${people.slice(0, 3).join(', ')} +${people.length - 3}` : people.join(', ')}
                        </span>
                      )}
                    </span>
                    {shared[row.id] && <Link2 className="h-3.5 w-3.5 shrink-0 text-gray-400" aria-label="Shared by link" />}
                    {open > 0 && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-sage px-2 py-0.5 text-[11px] font-medium text-ink">
                        <CircleCheck className="h-3 w-3" aria-hidden="true" />
                        {open} open
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </section>
  );
}
