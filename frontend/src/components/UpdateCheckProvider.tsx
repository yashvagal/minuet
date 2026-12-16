'use client'

import React, { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { notifyAllowed } from '@/lib/notify';

import { updateService, UpdateInfo } from '@/services/updateService';
import { getDistribution } from '@/lib/distribution';
import { UpdateDialog } from './UpdateDialog';
import { setUpdateDialogCallback } from './UpdateNotification';
import { UpdateCard, UpdateRequiredScreen } from './updates/UpdatePrompts';
import { firstSeen, updateRule, type UpdateRule } from '@/lib/updatePolicy';
import { useRecordingState } from '@/contexts/RecordingStateContext';

interface UpdateCheckContextType {
  updateInfo: UpdateInfo | null;
  /** The new version once it's downloaded and installing is just a restart. */
  readyVersion: string | null;
  isChecking: boolean;
  /** Resolves with the new version when one is ready, otherwise null. */
  checkForUpdates: (force?: boolean) => Promise<string | null>;
  showUpdateDialog: () => void;
}

const UpdateCheckContext = createContext<UpdateCheckContextType | undefined>(undefined);

const CHECK_EVERY_MS = 60 * 60 * 1000;
const FOCUS_CHECK_MS = 30 * 60 * 1000;
const LATER_MS = 3 * 60 * 60 * 1000;
const FAILED_SNOOZE_MS = 60 * 60 * 1000;
const LATER_KEY = 'minuetUpdateLater';
const BLOCK_SNOOZE_KEY = 'minuetUpdateBlockSnooze';

function readUntil(key: string, version: string): number {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null') as { version: string; until: number } | null;
    return saved?.version === version ? saved.until : 0;
  } catch {
    return 0;
  }
}

function writeUntil(key: string, version: string, until: number) {
  try {
    localStorage.setItem(key, JSON.stringify({ version, until }));
  } catch {
    // Without storage, Later lasts until the next launch.
  }
}

/** Tells the user through the OS when Minuet is in the background, since it often lives in the tray. */
async function notifyInBackground(version: string) {
  if (typeof document !== 'undefined' && document.hasFocus() && !document.hidden) return;
  if (!notifyAllowed('updates')) return;
  try {
    const n = await import('@tauri-apps/plugin-notification');
    let granted = await n.isPermissionGranted();
    if (!granted) granted = (await n.requestPermission()) === 'granted';
    if (granted) n.sendNotification({ title: `Minuet ${version} is ready`, body: 'Open Minuet and choose Update and restart. It takes under a minute.' });
  } catch {
    /* the sidebar button still shows it */
  }
}

/**
 * Finds new versions on start, every hour and when Minuet comes back to the front, downloads them quietly, then shows
 * a large card until the user updates (Later hides it for 3 hours) plus a system notification when Minuet is in the
 * background. The sidebar keeps an "Update to X" button. When the release is marked required, or the update has been
 * ignored for two days, a full-window screen asks for the update before Minuet can be used again (never while
 * recording).
 */
export function UpdateCheckProvider({ children }: { children: React.ReactNode }) {
  const [showDialog, setShowDialog] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [readyVersion, setReadyVersion] = useState<string | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const announced = useRef<string | null>(null);
  const lastCheck = useRef(0);
  const [rule, setRule] = useState<UpdateRule>({ block: false, reason: null, requiredAt: null });
  const [laterUntil, setLaterUntil] = useState(0);
  const [blockSnoozedUntil, setBlockSnoozedUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const { isRecording } = useRecordingState();

  const handleShowDialog = useCallback(() => setShowDialog(true), []);

  const checkForUpdates = useCallback(async (force = false): Promise<string | null> => {
    if ((await getDistribution()) === 'store') return null;
    if (!force && Date.now() - lastCheck.current < CHECK_EVERY_MS - 60_000) return updateService.getReadyVersion();
    lastCheck.current = Date.now();
    setIsChecking(true);
    try {
      const version = await updateService.prepare();
      if (!version) return null;
      const currentVersion = await getVersion();
      setUpdateInfo({ available: true, currentVersion, version });
      setReadyVersion(version);
      const seen = firstSeen(version, currentVersion);
      setRule(updateRule({ current: currentVersion, ready: version, raw: updateService.getReadyRaw(), firstSeenAt: seen, now: Date.now() }));
      setLaterUntil(readUntil(LATER_KEY, version));
      setBlockSnoozedUntil(readUntil(BLOCK_SNOOZE_KEY, version));
      if (announced.current !== version) {
        announced.current = version;
        void notifyInBackground(version);
      }
      return version;
    } catch (error) {
      console.warn('Update check skipped:', error);
      if (force) throw error;
      return null;
    } finally {
      setIsChecking(false);
    }
  }, []);

  useEffect(() => {
    setUpdateDialogCallback(handleShowDialog);
    return () => setUpdateDialogCallback(() => {});
  }, [handleShowDialog]);

  // On start (after things settle), every hour, and when Minuet comes back to the front after 30 minutes: it starts
  // with the computer and lives in the tray, so a new version should reach people the same day.
  useEffect(() => {
    const first = window.setTimeout(() => void checkForUpdates(true).catch(() => null), 15_000);
    const timer = window.setInterval(() => void checkForUpdates(false), CHECK_EVERY_MS);
    const onFocus = () => {
      if (Date.now() - lastCheck.current > FOCUS_CHECK_MS) void checkForUpdates(true).catch(() => null);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [checkForUpdates]);

  // The two-day deadline and Later both run out on their own; look again every minute.
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(tick);
  }, []);
  const required = !!readyVersion && (rule.block || (rule.requiredAt !== null && now >= rule.requiredAt));
  const reason = rule.reason ?? 'waited';
  const blocking = required && !isRecording && now >= blockSnoozedUntil;
  const showCard = !!readyVersion && !blocking && !showDialog && now >= laterUntil;

  const later = useCallback(() => {
    if (!readyVersion) return;
    const until = Date.now() + LATER_MS;
    writeUntil(LATER_KEY, readyVersion, until);
    setLaterUntil(until);
  }, [readyVersion]);

  const snoozeBlock = useCallback(() => {
    if (!readyVersion) return;
    const until = Date.now() + FAILED_SNOOZE_MS;
    writeUntil(BLOCK_SNOOZE_KEY, readyVersion, until);
    setBlockSnoozedUntil(until);
  }, [readyVersion]);

  // Tray menu: "Check for updates" (or "Install update" when one is ready).
  useEffect(() => {
    const handleTrayCheck = () => {
      void checkForUpdates(true).catch(() => null).then(() => setShowDialog(true));
    };
    window.addEventListener('check-updates-from-tray', handleTrayCheck);
    return () => window.removeEventListener('check-updates-from-tray', handleTrayCheck);
  }, [checkForUpdates]);

  return (
    <UpdateCheckContext.Provider value={{ updateInfo, readyVersion, isChecking, checkForUpdates, showUpdateDialog: handleShowDialog }}>
      {children}
      <UpdateDialog open={showDialog} onOpenChange={setShowDialog} updateInfo={updateInfo} />
      {showCard && readyVersion && (
        <UpdateCard version={readyVersion} requiredAt={rule.reason === 'required' ? null : rule.requiredAt} recording={isRecording} onLater={later} />
      )}
      {blocking && readyVersion && <UpdateRequiredScreen version={readyVersion} reason={reason} onSnooze={snoozeBlock} />}
    </UpdateCheckContext.Provider>
  );
}

export function useUpdateCheckContext() {
  const context = useContext(UpdateCheckContext);
  if (context === undefined) {
    throw new Error('useUpdateCheckContext must be used within UpdateCheckProvider');
  }
  return context;
}
