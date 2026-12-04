'use client';

import React from 'react';
import { Switch } from '@/components/ui/switch';
import { useWorkspace } from '@/lib/workspace/store';
import { CalendarConnect } from './CalendarConnect';
import { SettingRow, SettingsCard, SettingsPanel, selectClass } from '@/components/settings/SettingsUI';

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
              <select
                id="remind-minutes"
                value={settings.remindMinutesBefore}
                onChange={(e) => setSettings({ ...settings, remindMinutesBefore: Number(e.target.value) })}
                className={selectClass}
              >
                <option value={0}>When it starts</option>
                <option value={1}>1 minute before</option>
                <option value={2}>2 minutes before</option>
                <option value={5}>5 minutes before</option>
                <option value={10}>10 minutes before</option>
                <option value={15}>15 minutes before</option>
              </select>
            }
          />
        )}
      </SettingsCard>
    </SettingsPanel>
  );
}
