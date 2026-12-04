'use client';

import { Switch } from '@/components/ui/switch';
import { SettingRow, SettingsCard, selectClass } from '@/components/settings/SettingsUI';
import { useWorkspace } from '@/lib/workspace/store';

const LIMITS = [1, 2, 3, 4, 6];

/** Settings > Recordings: stop on its own when the meeting is over. */
export function AutoStopSettings() {
  const [settings, setSettings] = useWorkspace('autoStop');
  return (
    <SettingsCard>
      <SettingRow
        title="Stop when the meeting ends"
        description="When the call app lets go of your microphone, the other side goes quiet for 2 minutes, or a calendar meeting is past its end and quiet, a card counts down 30 seconds and then stops and saves. Press Keep recording to carry on."
        control={
          <Switch
            checked={settings.enabled}
            onCheckedChange={(enabled) => void setSettings({ ...settings, enabled })}
            aria-label="Stop when the meeting ends"
          />
        }
      />
      <SettingRow
        title="Ask after this long no matter what"
        htmlFor="auto-stop-limit"
        control={
          <select
            id="auto-stop-limit"
            value={settings.maxHours}
            disabled={!settings.enabled}
            onChange={(e) => void setSettings({ ...settings, maxHours: Number(e.target.value) })}
            className={selectClass}
          >
            {LIMITS.map((h) => (
              <option key={h} value={h}>{h} hour{h === 1 ? '' : 's'}</option>
            ))}
          </select>
        }
      />
    </SettingsCard>
  );
}
