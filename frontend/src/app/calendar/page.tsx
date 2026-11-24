'use client';

import React from 'react';
import { RefreshCw } from 'lucide-react';
import { PageShell } from '@/components/workspace/PageShell';
import { UpcomingMeetings } from '@/components/workspace/UpcomingMeetings';
import { refreshCalendar, useCalendar } from '@/lib/workspace/calendar';

export default function CalendarPage() {
  const { connected, cache } = useCalendar();
  return (
    <PageShell
      title="Coming up"
      description="Your meetings for the next two weeks. Start notes in one click, join the call, or get a brief on the people you're meeting."
      actions={
        connected ? (
          <button onClick={() => refreshCalendar()} className="inline-flex items-center gap-1.5 rounded-md border border-gray-200 bg-white px-3 py-1.5 text-xs text-gray-700 hover:border-gray-300">
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        ) : undefined
      }
    >
      <UpcomingMeetings days={14} title="Next two weeks" />
      {cache.errors.length > 0 && (
        <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          {cache.errors.map((error) => (
            <p key={error}>{error}</p>
          ))}
        </div>
      )}
    </PageShell>
  );
}
