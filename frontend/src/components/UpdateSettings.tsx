'use client';

import { useEffect, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';

import { SettingCard, primaryButtonClass, secondaryButtonClass } from '@/components/settings/SettingsUI';
import { useUpdateCheckContext } from '@/components/UpdateCheckProvider';
import { getDistribution, STORE_UPDATES_NOTE } from '@/lib/distribution';

/** Settings > General: the version you have, and a button to look for a newer one right now. */
export function UpdateSettings() {
  const { readyVersion, isChecking, checkForUpdates, showUpdateDialog } = useUpdateCheckContext();
  const [version, setVersion] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [fromStore, setFromStore] = useState(false);

  useEffect(() => {
    getVersion().then(setVersion).catch(() => setVersion(null));
    getDistribution().then((d) => setFromStore(d === 'store'));
  }, []);

  const busy = checking || isChecking;

  const checkNow = async () => {
    setChecking(true);
    try {
      const found = await checkForUpdates(true);
      setCheckedAt(new Date());
      if (found) showUpdateDialog();
      else toast.success("You're on the newest version", { description: version ? `Minuet ${version}` : undefined });
    } catch (error) {
      toast.error("Couldn't check for updates", { description: `${String(error)}. Check your connection and try again.` });
    } finally {
      setChecking(false);
    }
  };

  const status = readyVersion
    ? `Minuet ${readyVersion} is downloaded. Restart to install it; your meetings stay as they are.`
    : checkedAt
      ? `You have the newest version (checked at ${checkedAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}).`
      : 'Minuet also checks by itself when it opens and every 6 hours.';

  if (fromStore) {
    return <SettingCard title={version ? `Updates · you have ${version}` : 'Updates'} description={STORE_UPDATES_NOTE} />;
  }

  return (
    <SettingCard
      title={version ? `Updates · you have ${version}` : 'Updates'}
      description={status}
      control={
        readyVersion ? (
          <button type="button" onClick={showUpdateDialog} className={primaryButtonClass}>
            Update to {readyVersion}
          </button>
        ) : (
          <button type="button" onClick={() => void checkNow()} disabled={busy} className={secondaryButtonClass}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {busy ? 'Checking...' : 'Check for updates'}
          </button>
        )
      }
    />
  );
}
