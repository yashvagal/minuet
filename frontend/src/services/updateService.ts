/**
 * Update Service
 *
 * Handles automatic software updates using Tauri updater plugin.
 * Provides update checking, downloading, and installation functionality.
 */

import { check, Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { getVersion } from '@tauri-apps/api/app';

export interface UpdateInfo {
  available: boolean;
  currentVersion: string;
  version?: string;
  date?: string;
  body?: string;
  downloadUrl?: string;
}

export interface UpdateProgress {
  downloaded: number;
  total: number;
  percentage: number;
}

/**
 * Update Service
 * Singleton service for managing app updates
 */
export class UpdateService {
  private updateCheckInProgress = false;
  private lastCheckTime: number | null = null;
  private readonly CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

  /**
   * Check for available updates
   * @param force Force check even if recently checked
   * @returns Promise with update information
   */
  async checkForUpdates(force = false): Promise<UpdateInfo> {
    // Prevent concurrent update checks
    if (this.updateCheckInProgress) {
      throw new Error('Update check already in progress');
    }

    // Skip if checked recently (unless forced)
    if (!force && this.lastCheckTime) {
      const timeSinceLastCheck = Date.now() - this.lastCheckTime;
      if (timeSinceLastCheck < this.CHECK_INTERVAL_MS) {
        console.log('Skipping update check - checked recently');
        return {
          available: false,
          currentVersion: await getVersion(),
        };
      }
    }

    this.updateCheckInProgress = true;
    this.lastCheckTime = Date.now();

    try {
      const currentVersion = await getVersion();
      const update = await check();

      if (update?.available && update.version) {
        return {
          available: true,
          currentVersion,
          version: update.version,
          date: update.date,
          body: update.body,
        };
      }

      return {
        available: false,
        currentVersion,
      };
    } catch (error) {
      console.error('Failed to check for updates:', error);
      throw error;
    } finally {
      this.updateCheckInProgress = false;
    }
  }

  // The update found by the last check, downloaded in the background so installing is just a restart.
  private pending: Update | null = null;
  private readyVersion: string | null = null;
  private readyRaw: Record<string, unknown> | null = null;
  private preparing: Promise<string | null> | null = null;

  /** The version that's downloaded and ready to install, if any. */
  getReadyVersion(): string | null {
    return this.readyVersion;
  }

  /** The ready release's latest.json entry, for "required" and "minimum_version". */
  getReadyRaw(): Record<string, unknown> | null {
    return this.readyRaw;
  }

  /**
   * Checks for a new version and downloads it quietly. Resolves with the version once it's ready to install,
   * or null when there's nothing new. Safe to call repeatedly: a download already under way is shared.
   */
  async prepare(onProgress?: (progress: UpdateProgress) => void): Promise<string | null> {
    if (this.preparing) return this.preparing;
    this.preparing = (async () => {
      const update = await check();
      if (!update?.available || !update.version) return null;
      if (this.readyVersion === update.version && this.pending) return this.readyVersion;
      let total = 0;
      let downloaded = 0;
      await update.download((event) => {
        if (event.event === 'Started') total = event.data.contentLength ?? 0;
        if (event.event === 'Progress') downloaded += event.data.chunkLength;
        if (onProgress && total > 0) onProgress({ downloaded, total, percentage: Math.min(100, Math.round((downloaded / total) * 100)) });
      });
      this.pending = update;
      this.readyVersion = update.version;
      this.readyRaw = update.rawJson ?? null;
      return update.version;
    })();
    try {
      return await this.preparing;
    } finally {
      this.preparing = null;
    }
  }

  /** Installs the downloaded update (downloading it first if needed) and restarts Minuet. */
  async installAndRestart(onProgress?: (progress: UpdateProgress) => void): Promise<void> {
    if (!this.pending) {
      const version = await this.prepare(onProgress);
      if (!version) throw new Error("You're already on the newest version.");
    }
    await this.pending!.install();
    await relaunch();
  }

  /**
   * Download and install the available update
   * @param update The update object from checkForUpdates
   * @param onProgress Optional progress callback
   */
  async downloadAndInstall(update: Update, onProgress?: (progress: UpdateProgress) => void): Promise<void> {
    await update.download();
    onProgress?.({ downloaded: 100, total: 100, percentage: 100 });
    await update.install();
    await relaunch();
  }

  /**
   * Get the current app version
   * @returns Promise with version string
   */
  async getCurrentVersion(): Promise<string> {
    return getVersion();
  }

  /**
   * Check if an update check was performed recently
   * @returns true if checked within the interval
   */
  wasCheckedRecently(): boolean {
    if (!this.lastCheckTime) return false;
    const timeSinceLastCheck = Date.now() - this.lastCheckTime;
    return timeSinceLastCheck < this.CHECK_INTERVAL_MS;
  }
}

// Export singleton instance
export const updateService = new UpdateService();
