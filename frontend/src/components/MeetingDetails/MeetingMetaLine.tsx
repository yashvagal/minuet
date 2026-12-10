'use client';

import { useWorkspace } from '@/lib/workspace/store';

/** "Thu, Dec 4 · 3:00 PM · Priya Natarajan, Gokul" under the meeting title. */
export function MeetingMetaLine({ meetingId, createdAt }: { meetingId: string; createdAt?: string }) {
  const [links] = useWorkspace('meetingLinks');
  const link = links[meetingId];
  const when = new Date(link?.start ?? createdAt ?? '');
  const bits: string[] = [];
  if (!Number.isNaN(when.getTime())) {
    bits.push(when.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }));
    bits.push(when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
  }
  const others = (link?.attendees ?? []).filter((a) => !a.self).map((a) => a.name || a.email.split('@')[0]);
  if (others.length) bits.push(others.length > 3 ? `${others.slice(0, 3).join(', ')} +${others.length - 3}` : others.join(', '));
  if (!bits.length) return null;
  return <p className="mt-1 truncate text-sm text-gray-600">{bits.join(' · ')}</p>;
}
