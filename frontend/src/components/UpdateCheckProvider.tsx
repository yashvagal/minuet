'use client'

import React, { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { toast } from 'sonner';

import { updateService, UpdateInfo } from '@/services/updateService';
import { getDistribution } from '@/lib/distribution';
import { UpdateDialog } from './UpdateDialog';
import { setUpdateDialogCallback } from './UpdateNotification';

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

const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

/** Tells the user through the OS when Minuet is in the background, since it often lives in the tray. */
async function notifyInBackground(version: string) {
  if (typeof document !== 'undefined' && document.hasFocus() && !document.hidden) return;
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
 * Finds new versions on start and every 6 hours, downloads them quietly, then tells the user once (a message that
 * stays until dismissed, plus a system notification when Minuet is in the background). The sidebar keeps an
 * "Update ready" button until they install.
 */
export function UpdateCheckProvider({ children }: { children: React.ReactNode }) {
  const [showDialog, setShowDialog] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [readyVersion, setReadyVersion] = useState<string | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const announced = useRef<string | null>(null);
  const lastCheck = useRef(0);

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
      if (announced.current !== version) {
        announced.current = version;
        toast(`Minuet ${version} is ready`, {
          id: 'minuet-update',
          description: 'Restart to update. Your meetings and settings stay as they are.',
          duration: Infinity,
          action: { label: 'Update and restart', onClick: () => setShowDialog(true) },
        });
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

  // On start (after things settle) and every 6 hours: Minuet starts with the computer and lives in the tray.
  useEffect(() => {
    const first = window.setTimeout(() => void checkForUpdates(true).catch(() => null), 15_000);
    const timer = window.setInterval(() => void checkForUpdates(false), CHECK_EVERY_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [checkForUpdates]);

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
