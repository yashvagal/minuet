import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { toast } from 'sonner';

import { errorMessage } from '@/lib/errorMessage';

/**
 * The cloud transcript: after a meeting, the recording goes through Whisper large-v3-turbo on the user's own
 * Cloudflare account before the notes are written. It hears names and numbers that the on-device model misses.
 */
const SETTING = 'minuet.cloudTranscript';
const TRIED = 'minuet.cloudTranscriptTried';

export const CLOUD_TRANSCRIPT_PROVIDER = 'minuet-cloud';

export function cloudTranscriptEnabled(): boolean {
  try {
    return localStorage.getItem(SETTING) !== 'off';
  } catch {
    return true;
  }
}

export function setCloudTranscriptEnabled(on: boolean) {
  try {
    localStorage.setItem(SETTING, on ? 'on' : 'off');
  } catch {
    /* the default (on) applies */
  }
}

function readTried(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(TRIED) || '[]');
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Each meeting gets one automatic try, so leaving the page and coming back doesn't send it twice. */
export function markCloudTranscriptTried(meetingId: string): boolean {
  const tried = readTried();
  if (tried.includes(meetingId)) return false;
  try {
    localStorage.setItem(TRIED, JSON.stringify([meetingId, ...tried].slice(0, 50)));
  } catch {
    /* without storage it still runs once per page visit */
  }
  return true;
}

export async function cloudConnected(): Promise<boolean> {
  const status = await invoke<{ connected: boolean }>('cloud_notes_status').catch(() => null);
  return !!status?.connected;
}

type Progress = { meeting_id: string; progress_percentage: number; message: string };

/**
 * Runs the cloud transcript for a just-saved meeting and waits for it, showing progress. Returns true when the
 * transcript was replaced; on any problem the meeting keeps the transcript it has and notes go ahead.
 */
export async function improveTranscriptAfterMeeting(meetingId: string, folderPath: string, language: string | null): Promise<boolean> {
  const toastId = `cloud-transcript-${meetingId}`;
  toast.loading('Making the transcript more accurate', {
    id: toastId,
    description: 'Your Cloudflare account is listening to the recording again. Notes start right after.',
  });
  const stop = await listen<Progress>('retranscription-progress', (event) => {
    if (event.payload.meeting_id !== meetingId) return;
    toast.loading(`Making the transcript more accurate (${Math.round(event.payload.progress_percentage)}%)`, {
      id: toastId,
      description: event.payload.message,
    });
  }).catch(() => null);
  try {
    await invoke('cloud_transcript_after_meeting', { meetingId, meetingFolderPath: folderPath, language });
    toast.success('Transcript improved', { id: toastId, description: 'Writing the notes from it now.', duration: 4000 });
    return true;
  } catch (error) {
    const message = errorMessage(error, 'The cloud transcript did not finish.');
    if (/left today|allowance|didn't accept|Couldn't reach|took too long/i.test(message)) {
      toast.info('Kept the transcript from this computer', { id: toastId, description: message, duration: 8000 });
    } else {
      toast.dismiss(toastId);
      console.warn('Cloud transcript skipped:', message);
    }
    return false;
  } finally {
    stop?.();
  }
}
