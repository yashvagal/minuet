'use client';

import { Switch } from '@/components/ui/switch';
import { SettingRow, SettingsCard } from '@/components/settings/SettingsUI';
import { ChoiceSelect } from '@/components/ui/choice-select';
import { useWorkspace } from '@/lib/workspace/store';
import { RecorderShortcutSetting } from '@/components/RecorderShortcutSetting';

const LIMITS = [1, 2, 3, 4, 6];

/** Settings > Recordings: start when a call starts, stop on its own when the meeting is over. */
export function AutoStopSettings() {
  const [settings, setSettings] = useWorkspace('autoStop');
  const [detect, setDetect] = useWorkspace('meetingDetect');
  const muted = detect.mutedApps ?? [];
  const [dock, setDock] = useWorkspace('dockBesideCall');
  const [mini, setMini] = useWorkspace('miniRecorder');
  return (
    <SettingsCard>
      <RecorderShortcutSetting />
      <SettingRow
        title="Show a small recording timer over other apps"
        description="While Minuet records and you're in another app, a small timer with Pause and Stop stays at the top of the screen. It never takes focus from your call."
        control={<Switch checked={mini} onCheckedChange={(on) => void setMini(on)} aria-label="Show a small recording timer over other apps" />}
      />
      <SettingRow
        title="Offer to take notes when a call starts"
        description="When a call app (Zoom, Teams, Slack, a call in your browser and others) starts using your microphone and nothing is recording, a card asks whether to take notes, even for calls that aren't on your calendar. Screen recorders and other apps that use the mic don't count."
        control={
          <Switch
            checked={detect.enabled}
            onCheckedChange={(enabled) => void setDetect({ ...detect, enabled })}
            aria-label="Offer to take notes when a call starts"
          />
        }
      />
      <SettingRow
        title="Move Minuet beside the call"
        description="When you take notes from a meeting card, Minuet moves into a narrow column on the right of the screen so the call keeps most of it. Undo puts the window back."
        control={<Switch checked={dock} onCheckedChange={(on) => void setDock(on)} aria-label="Move Minuet beside the call" />}
      />
      {muted.length > 0 && (
        <SettingRow
          title="Never ask for"
          description="Apps you chose Not for on the card."
          control={
            <div className="flex flex-wrap justify-end gap-2">
              {muted.map((app) => (
                <button
                  key={app}
                  type="button"
                  onClick={() => void setDetect({ ...detect, mutedApps: muted.filter((m) => m !== app) })}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full border border-gray-300 px-3 text-sm text-ink hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss"
                  aria-label={`Ask again for ${app}`}
                >
                  {app}
                  <span aria-hidden="true" className="text-gray-500">&#x2715;</span>
                </button>
              ))}
            </div>
          }
        />
      )}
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
          <ChoiceSelect
            id="auto-stop-limit"
            value={settings.maxHours}
            disabled={!settings.enabled}
            onChange={(maxHours) => void setSettings({ ...settings, maxHours })}
            options={LIMITS.map((h) => ({ value: h, label: `${h} hour${h === 1 ? '' : 's'}` }))}
          />
        }
      />
    </SettingsCard>
  );
}
