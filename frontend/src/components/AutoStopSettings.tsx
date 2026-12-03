'use client';

import { Switch } from '@/components/ui/switch';
import { useWorkspace } from '@/lib/workspace/store';

const LIMITS = [1, 2, 3, 4, 6];

/** Settings > Recordings: stop on its own when the meeting is over. */
export function AutoStopSettings() {
  const [settings, setSettings] = useWorkspace('autoStop');
  return (
    <div className="mt-4 rounded-xl border border-gray-200 bg-white p-5">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-ink">Stop when the meeting ends</p>
          <p className="text-sm text-gray-600">
            When the call app lets go of your microphone, the other side goes quiet for 2 minutes, or a calendar meeting
            is past its end and quiet, a card counts down 30 seconds and then stops and saves. Press Keep recording to
            carry on.
          </p>
        </div>
        <Switch
          checked={settings.enabled}
          onCheckedChange={(enabled) => void setSettings({ ...settings, enabled })}
          aria-label="Stop when the meeting ends"
          className="shrink-0"
        />
      </div>
      <div className="mt-3 flex items-center justify-between gap-4">
        <label htmlFor="auto-stop-limit" className="text-sm text-gray-600">Ask after this long no matter what</label>
        <select
          id="auto-stop-limit"
          value={settings.maxHours}
          disabled={!settings.enabled}
          onChange={(e) => void setSettings({ ...settings, maxHours: Number(e.target.value) })}
          className="shrink-0 rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-sm text-ink disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-moss"
        >
          {LIMITS.map((h) => (
            <option key={h} value={h}>{h} hour{h === 1 ? '' : 's'}</option>
          ))}
        </select>
      </div>
    </div>
  );
}
