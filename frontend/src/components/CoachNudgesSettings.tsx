'use client';

import { Switch } from '@/components/ui/switch';
import { useWorkspace } from '@/lib/workspace/store';

/** Settings > Recordings: opt-in coaching hints during a call. */
export function CoachNudgesSettings() {
  const [on, setOn] = useWorkspace('coachNudges');
  return (
    <div className="mt-4 flex items-center justify-between gap-4 rounded-xl border border-gray-200 bg-white p-5">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-ink">Coaching hints during calls</p>
        <p className="text-sm text-gray-600">
          A quiet notification when you&apos;ve talked for 3 minutes straight, and 5 minutes before a calendar meeting ends
          if no next steps have come up yet. The scorecard after each call is in the Meeting coach agent either way.
        </p>
      </div>
      <Switch checked={on} onCheckedChange={(next) => void setOn(next)} aria-label="Coaching hints during calls" className="shrink-0" />
    </div>
  );
}
