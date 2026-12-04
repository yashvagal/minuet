'use client';

import { Switch } from '@/components/ui/switch';
import { SettingCard } from '@/components/settings/SettingsUI';
import { useWorkspace } from '@/lib/workspace/store';

/** Settings > Recordings: opt-in coaching hints during a call. */
export function CoachNudgesSettings() {
  const [on, setOn] = useWorkspace('coachNudges');
  return (
    <SettingCard
      title="Coaching hints during calls"
      description="A quiet notification when you've talked for 3 minutes straight, and 5 minutes before a calendar meeting ends if no next steps have come up yet. The scorecard after each call is in the Meeting coach agent either way."
      control={<Switch checked={on} onCheckedChange={(next) => void setOn(next)} aria-label="Coaching hints during calls" />}
    />
  );
}
