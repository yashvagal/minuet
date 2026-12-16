'use client';

import { useEffect, useState } from 'react';
import { Switch } from '@/components/ui/switch';
import { SettingRow, SettingsCard } from '@/components/settings/SettingsUI';
import { NOTIFY_PREFS_EVENT, notifyPrefs, setNotifyPrefs, type NotifyKind, type NotifyPrefs } from '@/lib/notify';

const KINDS: Array<{ kind: NotifyKind; title: string; description: string }> = [
  { kind: 'meetings', title: 'Meetings', description: 'The card when a meeting is about to start or an app picks up your mic, and nudges during a call.' },
  { kind: 'reminders', title: 'Promises', description: 'Once a day, what you promised that is due or late.' },
  { kind: 'updates', title: 'Updates', description: 'A notification when a new version is ready (the update card in Minuet still shows).' },
  { kind: 'agents', title: 'Notes and agents', description: 'When notes are ready and when an agent finds something, like a decision that changed.' },
];

/**
 * Settings > General > Notifications: one switch that really covers everything, then one per kind. Recording
 * start and stop follow the master switch. The "stopping your recording" countdown always shows, so a recording
 * never ends without warning.
 */
export function NotificationSettingsCard({
  recordingOn,
  onRecordingChange,
}: {
  recordingOn: boolean;
  onRecordingChange: (on: boolean) => void;
}) {
  const [prefs, setPrefs] = useState<NotifyPrefs>(() => notifyPrefs());
  useEffect(() => {
    const sync = () => setPrefs(notifyPrefs());
    window.addEventListener(NOTIFY_PREFS_EVENT, sync);
    return () => window.removeEventListener(NOTIFY_PREFS_EVENT, sync);
  }, []);

  const update = (next: NotifyPrefs) => {
    setPrefs(next);
    setNotifyPrefs(next);
  };

  return (
    <SettingsCard
      title="Notifications"
      description="Inside Minuet they show in the bottom-right corner; when Minuet is hidden, as Windows or Mac notifications. Never both."
      action={
        <Switch
          checked={prefs.all}
          onCheckedChange={(on) => {
            update({ ...prefs, all: on });
            onRecordingChange(on);
          }}
          aria-label="All notifications"
        />
      }
    >
      {prefs.all && (
        <>
          {KINDS.map((k) => (
            <SettingRow
              key={k.kind}
              title={k.title}
              description={k.description}
              control={
                <Switch
                  checked={prefs[k.kind]}
                  onCheckedChange={(on) => update({ ...prefs, [k.kind]: on })}
                  aria-label={k.title}
                />
              }
            />
          ))}
          <SettingRow
            title="Recording started and stopped"
            description="A Windows or Mac notification each time. The recording timer already shows this, so it's off by default."
            control={<Switch checked={recordingOn} onCheckedChange={onRecordingChange} aria-label="Recording started and stopped" />}
          />
        </>
      )}
    </SettingsCard>
  );
}
