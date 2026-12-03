import { invoke } from '@tauri-apps/api/core';

import { MAX_VOICES } from '@/lib/speakers';
import type { MeetingLink } from './types';

/**
 * A one-on-one from the calendar: every voice on the call is the one other person invited, so name them
 * now. With more people invited the user picks names in the transcript instead (a wrong guess is worse than
 * "Speaker 2").
 */
export async function autoNameSpeakers(meetingId: string, link: MeetingLink): Promise<void> {
  const others = link.attendees.filter((a) => !a.self);
  if (others.length !== 1) return;
  const name = (others[0].name || others[0].email.split('@')[0]).trim();
  if (!name) return;
  for (let n = 1; n <= MAX_VOICES; n++) {
    try {
      await invoke<number>('transcripts_rename_speaker', { meetingId, from: `system:${n}`, to: name });
    } catch {
      return;
    }
  }
}
