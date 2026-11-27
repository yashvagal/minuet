'use client';

import React from 'react';
import { Switch } from '@/components/ui/switch';
import { useWorkspace } from '@/lib/workspace/store';
import { CalendarConnect } from './CalendarConnect';

export function CalendarSettings() {
  const [settings, setSettings] = useWorkspace('calendar');

  return (
    <div className="max-w-2xl space-y-8 py-6">
      <section className="space-y-3">
        <div>
          <h3 className="text-base font-semibold text-gray-900">Calendars</h3>
          <p className="mt-1 text-sm text-gray-600">
            Connect one or more calendars. Minuet lists upcoming meetings, names notes after the event, adds the attendees, and can brief you beforehand.
          </p>
        </div>
        <CalendarConnect />
      </section>

      <section className="space-y-3">
        <h3 className="text-base font-semibold text-gray-900">Meeting reminders</h3>
        <label className="flex items-center justify-between gap-4 rounded-lg border border-gray-200 bg-white px-4 py-3">
          <span>
            <span className="block text-sm font-medium text-gray-900">Remind me to take notes</span>
            <span className="block text-xs text-gray-500">A small card in the top-right corner of your screen before each meeting, with Join and take notes. It shows even when Minuet is in the tray and never takes your focus.</span>
          </span>
          <Switch checked={settings.remindersOn} onCheckedChange={(on) => setSettings({ ...settings, remindersOn: on })} />
        </label>
        {settings.remindersOn && (
          <label className="flex items-center justify-between gap-4 rounded-lg border border-gray-200 bg-white px-4 py-3">
            <span className="text-sm font-medium text-gray-900">How early</span>
            <select
              value={settings.remindMinutesBefore}
              onChange={(e) => setSettings({ ...settings, remindMinutesBefore: Number(e.target.value) })}
              className="rounded-md border border-gray-200 bg-white px-2 py-1.5 text-sm"
            >
              <option value={0}>When it starts</option>
              <option value={1}>1 minute before</option>
              <option value={2}>2 minutes before</option>
              <option value={5}>5 minutes before</option>
              <option value={10}>10 minutes before</option>
              <option value={15}>15 minutes before</option>
            </select>
          </label>
        )}
      </section>
    </div>
  );
}
