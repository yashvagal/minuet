'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { invoke } from '@tauri-apps/api/core';
import { runAutoAgents } from '@/lib/workspace/agents';
import { listMeetings, loadMeeting } from '@/lib/workspace/ai';
import { notifyWebhooks } from '@/lib/workspace/sharing';
import { claimPendingEvent, hasCalendar, refreshCalendar } from '@/lib/workspace/calendar';
import { loadWorkspace, readWorkspace, updateWorkspace, writeWorkspace } from '@/lib/workspace/store';
import type { CalendarEvent } from '@/lib/workspace/types';
import { startNotesFor } from './UpcomingMeetings';

const CALENDAR_EVERY_MS = 5 * 60_000;
const TICK_MS = 20_000;
const AGENTS_EVERY_MS = 3 * 60_000;

/** After a recording is saved, the notepad text and screen snapshots move onto that meeting. */
async function claimLiveNotes(isRecording: boolean) {
  const live = readWorkspace('liveNotes');
  if (!live || isRecording) return;
  const shots = live.snapshots ?? [];
  if (!live.text.trim() && !shots.length) {
    await writeWorkspace('liveNotes', null);
    return;
  }
  const startedAt = new Date(live.startedAt).getTime();
  const meeting = (await listMeetings()).find((m) => new Date(m.started_at).getTime() >= startedAt - 2 * 60_000);
  if (!meeting) return;
  if (live.text.trim()) await updateWorkspace('myNotes', (notes) => ({ ...notes, [meeting.id]: live.text }));
  if (shots.length) await updateWorkspace('snapshots', (all) => ({ ...all, [meeting.id]: [...(all[meeting.id] ?? []), ...shots] }));
  await writeWorkspace('liveNotes', null);
}

/** Once a meeting has notes: a "notes ready" notification, then the user's webhooks (Settings > Connections). */
async function announceReadyNotes() {
  const cutoff = Date.now() - 2 * 86_400_000;
  const announced = new Set(readWorkspace('notesReadyNotified'));
  const hooked = new Set(readWorkspace('sharing').notifiedMeetings);
  const wantsHooks = readWorkspace('sharing').webhooks.length > 0;
  for (const item of await listMeetings()) {
    if (new Date(item.started_at).getTime() < cutoff) continue;
    if (announced.has(item.id) && (!wantsHooks || hooked.has(item.id))) continue;
    const meeting = await loadMeeting(item.id);
    if (!meeting?.summary_markdown) continue;
    if (!announced.has(item.id)) {
      await updateWorkspace('notesReadyNotified', (ids) => [...ids.slice(-300), item.id]);
      // Meetings that already had notes before this feature arrived are marked without a ping.
      if (Date.now() - new Date(item.started_at).getTime() < 6 * 3_600_000) {
        void osNotify('Your notes are ready', meeting.title);
      }
    }
    if (wantsHooks) await notifyWebhooks(meeting);
  }
}

/** Deletes transcripts past the retention period set in Settings > Privacy, at most twice a day. */
async function applyRetention() {
  const privacy = readWorkspace('privacy');
  if (!privacy.transcriptRetentionDays) return;
  const last = privacy.lastPurgeAt ? new Date(privacy.lastPurgeAt).getTime() : 0;
  if (Date.now() - last < 12 * 3_600_000) return;
  await invoke<number>('assistant_purge_transcripts', { olderThanDays: privacy.transcriptRetentionDays });
  await updateWorkspace('privacy', (p) => ({ ...p, lastPurgeAt: new Date().toISOString() }));
}

async function osNotify(title: string, body: string) {
  try {
    const notification = await import('@tauri-apps/plugin-notification');
    let granted = await notification.isPermissionGranted();
    if (!granted) granted = (await notification.requestPermission()) === 'granted';
    if (granted) notification.sendNotification({ title, body });
  } catch {
    // notifications are a nice-to-have; the in-app toast still shows
  }
}

/**
 * Background jobs for the Granola-style features: keeps the calendar fresh, nudges you when a meeting
 * starts, links new recordings to their calendar event, and runs the agents you switched on.
 */
export function WorkspaceRunner() {
  const router = useRouter();
  const { isRecording } = useRecordingState();
  const recordingRef = useRef(isRecording);
  recordingRef.current = isRecording;

  useEffect(() => {
    let cancelled = false;
    let lastCalendar = 0;
    let lastAgents = 0;

    const remind = async () => {
      const settings = readWorkspace('calendar');
      if (!settings.remindersOn || recordingRef.current) return;
      const now = Date.now();
      const lead = Math.max(0, settings.remindMinutesBefore) * 60_000;
      const dismissed = new Set(readWorkspace('dismissedReminders'));
      const due = readWorkspace('calendarCache').events.filter((event: CalendarEvent) => {
        if (event.allDay || dismissed.has(event.key)) return false;
        const start = new Date(event.start).getTime();
        return start - lead <= now && now < start + 5 * 60_000;
      });
      for (const event of due) {
        await updateWorkspace('dismissedReminders', (keys) => [...keys.slice(-200), event.key]);
        toast(event.title, {
          description: 'Starting now. Take notes with Minuet?',
          duration: 60_000,
          action: { label: 'Start notes', onClick: () => startNotesFor(event, router) },
        });
        void osNotify(event.title, 'Starting now. Open Minuet to take notes.');
      }
    };

    const tick = async () => {
      if (cancelled) return;
      const now = Date.now();
      try {
        if (hasCalendar() && now - lastCalendar > CALENDAR_EVERY_MS) {
          lastCalendar = now;
          await refreshCalendar();
        }
        await remind();
        if (readWorkspace('pendingEvent')) await claimPendingEvent(await listMeetings());
        await claimLiveNotes(recordingRef.current);
        if (!recordingRef.current && now - lastAgents > AGENTS_EVERY_MS) {
          lastAgents = now;
          await runAutoAgents();
          await announceReadyNotes();
          await applyRetention();
        }
      } catch (error) {
        console.warn('Workspace background job failed', error);
      }
    };

    loadWorkspace().then(tick);
    const timer = setInterval(tick, TICK_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [router]);

  return null;
}
