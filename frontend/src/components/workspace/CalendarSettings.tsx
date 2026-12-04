'use client';

import React from 'react';
import { Switch } from '@/components/ui/switch';
import { useWorkspace } from '@/lib/workspace/store';
import { CalendarConnect } from './CalendarConnect';
import { SettingRow, SettingsCard, SettingsPanel } from '@/components/settings/SettingsUI';
import { ChoiceSelect } from '@/components/ui/choice-select';

export function CalendarSettings() {
  const [settings, setSettings] = useWorkspace('calendar');

  return (
    <SettingsPanel
      title="Calendar"
      description="Connect one or more calendars. Minuet lists upcoming meetings, names notes after the event, adds the attendees, and can brief you beforehand."
    >
      <CalendarConnect />

      <SettingsCard title="Meeting reminders">
        <SettingRow
          title="Remind me to take notes"
          description="A small card in the top-right corner of your screen before each meeting, with Join and take notes. It shows even when Minuet is in the tray and never takes your focus."
          control={
            <Switch
              checked={settings.remindersOn}
              onCheckedChange={(on) => setSettings({ ...settings, remindersOn: on })}
              aria-label="Remind me to take notes"
            />
          }
        />
        {settings.remindersOn && (
          <SettingRow
            title="How early"
            htmlFor="remind-minutes"
            control={
              <ChoiceSelect
                id="remind-minutes"
                value={settings.remindMinutesBefore}
                onChange={(remindMinutesBefore) => setSettings({ ...settings, remindMinutesBefore })}
                options={[
                  { value: 0, label: 'When it starts' },
                  ...[1, 2, 5, 10, 15].map((m) => ({ value: m, label: `${m} minute${m === 1 ? '' : 's'} before` })),
                ]}
              />
            }
          />
        )}
      </SettingsCard>
    </SettingsPanel>
  );
}
