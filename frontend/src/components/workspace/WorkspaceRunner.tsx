'use client';

import { useEffect, useRef } from 'react';
import { OPEN_CLOUD_NOTES_SETUP_KEY } from '@/contexts/OnboardingContext';
import { listen } from '@tauri-apps/api/event';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { notifyAllowed, notifyUser } from '@/lib/notify';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { invoke } from '@tauri-apps/api/core';
import { runAutoAgents } from '@/lib/workspace/agents';
import { listMeetings, loadMeeting } from '@/lib/workspace/ai';
import { notifyWebhooks } from '@/lib/workspace/sharing';
import { duePromiseReminder, openLineFor } from '@/lib/workspace/promises';
import { autoLinkMeetings, claimPendingEvent, expectVoicesNow, hasCalendar, refreshCalendar } from '@/lib/workspace/calendar';
import { wantsNotesPrompt } from '@/lib/workspace/calendar/holds';
import { loadWorkspace, readWorkspace, updateWorkspace, writeWorkspace } from '@/lib/workspace/store';
import type { CalendarEvent, DecisionConflict } from '@/lib/workspace/types';
import type { Snapshot } from '@/lib/workspace/store';
import { startNotesFor } from './UpcomingMeetings';
import { callAppHoldsMic, callApps, detectedTitle, relatedEvent } from '@/lib/workspace/meetingDetect';
import { endReason } from '@/lib/workspace/meetingEnd';
import { useTranscripts } from '@/contexts/TranscriptContext';
import { liveSectionsTick, resetLiveSections } from '@/lib/workspace/liveSections';
import { dictionaryEntries } from '@/lib/workspace/ai';
import { useMiniRecorder } from '@/hooks/useMiniRecorder';

const CALENDAR_EVERY_MS = 5 * 60_000;
const TICK_MS = 20_000;
const AGENTS_EVERY_MS = 3 * 60_000;

/** True from the moment Rondo captions start until their meeting is saved (or nothing was). */
let rondoCallOpen = false;

/** Moves the notepad text and screen snapshots onto one meeting. */
async function moveLiveNotesTo(meetingId: string) {
  const live = readWorkspace('liveNotes');
  if (!live) return;
  const shots = live.snapshots ?? [];
  if (live.text.trim()) await updateWorkspace('myNotes', (notes) => ({ ...notes, [meetingId]: live.text }));
  if (shots.length) await updateWorkspace('snapshots', (all) => ({ ...all, [meetingId]: [...(all[meetingId] ?? []), ...shots] }));
  await writeWorkspace('liveNotes', null);
}

/** After a recording is saved, the notepad text and screen snapshots move onto that meeting. */
async function claimLiveNotes(isRecording: boolean) {
  const live = readWorkspace('liveNotes');
  // A Rondo call's screens go to its own meeting once that is saved (see the rondo-tap-saved listener).
  if (!live || isRecording || rondoCallOpen) return;
  const shots = live.snapshots ?? [];
  if (!live.text.trim() && !shots.length) {
    await writeWorkspace('liveNotes', null);
    return;
  }
  const startedAt = new Date(live.startedAt).getTime();
  const meeting = (await listMeetings()).find((m) => new Date(m.started_at).getTime() >= startedAt - 2 * 60_000);
  if (!meeting) return;
  await moveLiveNotesTo(meeting.id);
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
        void notifyUser('agents', { title: 'Your notes are ready', body: meeting.title });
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

/** The always-on-top "meeting coming up" card in the corner of the screen. False if it couldn't be shown. */
async function showMeetingPopup(event: CalendarEvent): Promise<boolean> {
  const others = event.attendees.filter((a) => !a.self);
  const names = others.map((a) => a.name || a.email.split('@')[0]);
  const people = !names.length ? null : names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', ');
  try {
    await invoke('meeting_popup_show', {
      meeting: {
        key: event.key,
        title: event.title,
        start: event.start,
        end: event.end,
        meetingUrl: event.meetingUrl,
        people,
        sourceLabel: event.sourceLabel,
        openLine: openLineFor(event),
      },
    });
    return true;
  } catch (error) {
    console.warn('Meeting popup unavailable', error);
    return false;
  }
}

/** Notes started from a meeting card: put Minuet in a column beside the call (Settings > Recordings), with Undo. */
async function dockBesideCall() {
  if (!readWorkspace('dockBesideCall')) return;
  try {
    await invoke('window_dock_beside_call');
    toast('Minuet is beside your call', {
      duration: 6_000,
      action: { label: 'Undo', onClick: () => void invoke('window_undock').catch(() => undefined) },
    });
  } catch {
    // the window stays where it was
  }
}

/** Starts a recording that isn't tied to a calendar meeting (from the "Meeting detected" card). */
function startAdhocNotes(router: ReturnType<typeof useRouter>) {
  if (window.location.pathname === '/') {
    window.dispatchEvent(new CustomEvent('start-recording-from-sidebar'));
    return;
  }
  try {
    sessionStorage.setItem('autoStartRecording', 'true');
  } catch {
    // without sessionStorage the user presses record themselves
  }
  router.push('/');
}

/** Only for the "is your meeting over?" fallback, which must reach the user whatever their settings say. */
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
  const { isRecording, isPaused } = useRecordingState();
  useMiniRecorder();
  const recordingRef = useRef(isRecording);
  recordingRef.current = isRecording;
  const { transcripts } = useTranscripts();
  const liveReadRef = useRef<{ on: boolean; dictionary: Awaited<ReturnType<typeof dictionaryEntries>>; lastTick: number } | null>(null);

  // Setup finished with "Free cloud notes": open the Cloudflare setup once.
  useEffect(() => {
    let pending = false;
    try {
      pending = localStorage.getItem(OPEN_CLOUD_NOTES_SETUP_KEY) === '1';
      if (pending) localStorage.removeItem(OPEN_CLOUD_NOTES_SETUP_KEY);
    } catch {
      return;
    }
    if (!pending) return;
    void writeWorkspace('cloudNotesNudged', true).catch(() => undefined);
    router.push('/settings?tab=summaryModels');
  }, [router]);

  // One-time tip: notes in seconds with the user's own free Cloudflare account.
  useEffect(() => {
    const timer = window.setTimeout(async () => {
      await loadWorkspace().catch(() => undefined);
      if (readWorkspace('cloudNotesNudged')) return;
      const status = await invoke<{ connected: boolean }>('cloud_notes_status').catch(() => null);
      if (!status || status.connected) return;
      await writeWorkspace('cloudNotesNudged', true);
      toast('Notes in seconds, free', {
        description: 'Connect your own free Cloudflare account and meeting notes are written in the cloud instead of on this computer.',
        action: { label: 'Set up', onClick: () => router.push('/settings?tab=summaryModels') },
        duration: 15000,
      });
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [router]);

  // Reading the meeting while it records: only with the built-in engine (the cloud is fast enough without it).
  useEffect(() => {
    if (!isRecording) {
      liveReadRef.current = null;
      return;
    }
    resetLiveSections();
    let cancelled = false;
    void (async () => {
      const config = await invoke<{ provider?: string } | null>('api_get_model_config').catch(() => null);
      const dictionary = await dictionaryEntries().catch(() => []);
      if (cancelled) return;
      liveReadRef.current = { on: config?.provider === 'builtin-ai' && readWorkspace('liveReading') !== false, dictionary, lastTick: 0 };
    })();
    return () => {
      cancelled = true;
    };
  }, [isRecording]);

  useEffect(() => {
    const live = liveReadRef.current;
    if (!isRecording || isPaused || !live?.on || Date.now() - live.lastTick < 15_000) return;
    live.lastTick = Date.now();
    void liveSectionsTick(transcripts, live.dictionary);
  }, [transcripts, isRecording, isPaused]);
  const popupKeyRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let lastCalendar = 0;
    let lastAgents = 0;

    const remind = async () => {
      const settings = readWorkspace('calendar');
      if (!settings.remindersOn || recordingRef.current || !notifyAllowed('meetings')) return;
      const now = Date.now();
      const lead = Math.max(0, settings.remindMinutesBefore) * 60_000;
      const dismissed = new Set(readWorkspace('dismissedReminders'));
      const due = readWorkspace('calendarCache')
        .events.filter((event: CalendarEvent) => {
          if (!wantsNotesPrompt(event) || dismissed.has(event.key)) return false;
          const start = new Date(event.start).getTime();
          return start - lead <= now && now < start + 5 * 60_000;
        })
        .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
      const showing = popupKeyRef.current && readWorkspace('calendarCache').events.find((e: CalendarEvent) => e.key === popupKeyRef.current);
      // The card closes itself 10 minutes after its meeting starts; forget it a little after that in any case.
      if (popupKeyRef.current && (!showing || now > new Date(showing.start).getTime() + 11 * 60_000)) popupKeyRef.current = null;
      for (const event of due) {
        // One card at a time, like Granola: the next meeting waits until this one is answered.
        if (popupKeyRef.current) return;
        await updateWorkspace('dismissedReminders', (keys) => [...keys.slice(-200), event.key]);
        if (await showMeetingPopup(event)) {
          popupKeyRef.current = event.key;
          return;
        }
        // No popup window (it failed to open): fall back to the in-app toast and a system notification.
        const mins = Math.round((new Date(event.start).getTime() - now) / 60_000);
        const when = mins >= 1 ? `Starts in ${mins} min.` : 'Starting now.';
        void notifyUser('meetings', {
          title: event.title,
          body: `${when} Take notes with Minuet?`,
          duration: 60_000,
          action: { label: 'Start notes', onClick: () => startNotesFor(event, router) },
        });
      }
    };

    // Promise keeper: once a day from 9 AM, what you promised that is due today or late. Never mid-recording.
    const remindPromises = async () => {
      if (recordingRef.current) return;
      const reminder = await duePromiseReminder();
      if (!reminder) return;
      void notifyUser('reminders', {
        title: reminder.title,
        body: reminder.body,
        duration: 30_000,
        action: { label: 'Open Promises', onClick: () => router.push('/promises') },
      });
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
        await remindPromises();
        if (readWorkspace('pendingEvent')) await claimPendingEvent(await listMeetings());
        if (!recordingRef.current && readWorkspace('calendarCache').events.length) await autoLinkMeetings(await listMeetings());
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

    loadWorkspace()
      .then(async () => {
        // The Nov 26 build moved the default to 10 minutes; Yash asked for 1 minute on Nov 27. Only the default moves back.
        if (!readWorkspace('reminderLeadV3')) {
          const calendar = readWorkspace('calendar');
          if (calendar.remindMinutesBefore === 10) await writeWorkspace('calendar', { ...calendar, remindMinutesBefore: 1 });
          await writeWorkspace('reminderLeadV2', true);
          await writeWorkspace('reminderLeadV3', true);
        }
      })
      .then(tick);
    const timer = setInterval(tick, TICK_MS);

    // Buttons on the meeting card (see src-tauri/src/meeting_popup.rs).
    const stopListening = listen<{ action: string; key: string }>('meeting-popup-action', ({ payload }) => {
      if (popupKeyRef.current === payload.key) popupKeyRef.current = null;
      if (payload.action !== 'join' && payload.action !== 'start') return;
      const event = readWorkspace('calendarCache').events.find((e: CalendarEvent) => e.key === payload.key);
      if (event && !recordingRef.current) {
        startNotesFor(event, router);
        void dockBesideCall();
      }
    });

    return () => {
      cancelled = true;
      clearInterval(timer);
      void stopListening.then((stop) => stop());
    };
  }, [router]);

  // Meeting detected: another app started using the mic while nothing records and no meeting card shows, so
  // calls that aren't on the calendar still get notes. Asked once per app each time it picks up the mic.
  const detectRef = useRef<{ key: string; app: string | null; event: CalendarEvent | null } | null>(null);
  useEffect(() => {
    if (isRecording) {
      if (detectRef.current) {
        const key = detectRef.current.key;
        detectRef.current = null;
        void invoke('meeting_popup_hide', { key }).catch(() => undefined);
      }
      return;
    }
    let holdingSince: number | null = null;
    const asked = new Set<string>();
    const timer = setInterval(async () => {
      const settings = readWorkspace('meetingDetect');
      if (!settings?.enabled || recordingRef.current || !notifyAllowed('meetings')) return;
      const mic = await invoke<{ supported: boolean; in_use: boolean; apps: string[] }>('meeting_mic_use').catch(() => null);
      if (!mic?.supported) return;
      const meetingNow = relatedEvent(readWorkspace('calendarCache').events as CalendarEvent[], Date.now());
      const apps = callApps(mic.apps ?? [], settings.mutedApps ?? [], { allowUnknown: !!meetingNow });
      const holding = mic.apps?.length ? apps.length > 0 : mic.in_use;
      if (!holding) {
        holdingSince = null;
        asked.clear();
        if (detectRef.current) {
          const key = detectRef.current.key;
          detectRef.current = null;
          void invoke('meeting_popup_hide', { key }).catch(() => undefined);
        }
        return;
      }
      if (holdingSince === null) holdingSince = Date.now();
      // A few seconds of holding the mic: a quick voice memo or a mic test shouldn't pop a card.
      if (Date.now() - holdingSince < 8_000) return;
      const app = apps[0] ?? null;
      const id = app ?? 'mic';
      if (asked.has(id) || detectRef.current || popupKeyRef.current) return;
      asked.add(id);
      const event = relatedEvent(readWorkspace('calendarCache').events as CalendarEvent[], Date.now());
      const { title, meta } = detectedTitle(app);
      const key = `detected:${Date.now()}`;
      detectRef.current = { key, app, event };
      const now = new Date().toISOString();
      try {
        await invoke('meeting_popup_show', {
          meeting: { key, title: event ? event.title : title, start: now, end: now, meetingUrl: null, people: meta, sourceLabel: app, kind: 'detected' },
        });
      } catch {
        detectRef.current = null;
      }
    }, 4_000);
    const actions = listen<{ action: string; key: string }>('meeting-popup-action', async ({ payload }) => {
      const detected = detectRef.current;
      if (!detected || detected.key !== payload.key) return;
      detectRef.current = null;
      if (payload.action === 'mute' && detected.app) {
        await updateWorkspace('meetingDetect', (d) => ({ ...d, mutedApps: Array.from(new Set([...(d.mutedApps ?? []), detected.app as string])) }));
        toast(`Minuet won't ask about ${detected.app} again`, {
          description: 'Turn it back on in Settings > Recordings.',
        });
        return;
      }
      if (payload.action !== 'start' || recordingRef.current) return;
      if (detected.event) startNotesFor(detected.event, router);
      else startAdhocNotes(router);
      void dockBesideCall();
    });
    return () => {
      clearInterval(timer);
      void actions.then((stop) => stop());
    };
  }, [isRecording, router]);

  // Live coaching hints (opt-in): a long stretch of you talking, and a nudge to settle next steps near the end.
  useEffect(() => {
    if (!isRecording || !readWorkspace('coachNudges')) return;
    let runStart: number | null = null;
    let nudgedRun = false;
    let heardNextSteps = false;
    let endNudged = false;
    const NEXT_STEPS = /\b(next steps?|action items?|follow[- ]up|i'?ll send|we'?ll send|by (monday|tuesday|wednesday|thursday|friday)|who owns|owner)\b/i;
    const stop = listen<{ text: string; speaker: string; audio_start_time: number; audio_end_time: number; is_partial: boolean }>('transcript-update', ({ payload }) => {
      if (payload.is_partial) return;
      if (NEXT_STEPS.test(payload.text)) heardNextSteps = true;
      if (payload.speaker !== 'mic') {
        runStart = null;
        nudgedRun = false;
        return;
      }
      if (runStart === null) runStart = payload.audio_start_time;
      if (!nudgedRun && payload.audio_end_time - runStart >= 180) {
        nudgedRun = true;
        void notifyUser('meetings', { title: "You've talked for 3 minutes straight", body: 'A good moment to pause and ask a question.' });
      }
    });
    const endTimer = setInterval(() => {
      const end = readWorkspace('pendingEvent')?.end;
      if (!end || endNudged || heardNextSteps) return;
      const left = new Date(end).getTime() - Date.now();
      if (left > 0 && left <= 5 * 60_000) {
        endNudged = true;
        void notifyUser('meetings', { title: '5 minutes left', body: 'No next steps yet. Agree on who does what by when.' });
      }
    }, 30_000);
    return () => {
      clearInterval(endTimer);
      void stop.then((unlisten) => unlisten());
    };
  }, [isRecording]);

  // Meeting seems over: show the countdown card, which stops and saves unless you keep recording.
  useEffect(() => {
    const settings = readWorkspace('autoStop');
    if (!isRecording || isPaused || !settings.enabled) return;
    const startedAt = Date.now();
    const key = `ending:${startedAt}`;
    // Transcript lines as a fallback where live sound levels aren't available.
    let lastMicLine: number | null = null;
    let lastCallLine: number | null = null;
    let callAppActive = false;
    let seenCallApp = false;
    let releasedAt: number | null = null;
    let keptAt: number | null = null;
    let cardShown = false;
    let cardShownAt = 0;

    // Same as "Keep recording": the reason that showed the card is still true, so without this the next
    // check shows it again and the card flickers in and out for the rest of the call.
    const keepGoing = () => {
      keptAt = Date.now();
      seenCallApp = false;
      releasedAt = null;
    };

    const hideCard = () => {
      if (!cardShown) return;
      cardShown = false;
      void invoke('meeting_popup_hide', { key }).catch(() => undefined);
    };

    const speech = listen<{ speaker: string; is_partial: boolean }>('transcript-update', ({ payload }) => {
      if (payload.is_partial) return;
      if (payload.speaker === 'mic') lastMicLine = Date.now();
      else lastCallLine = Date.now();
    });

    const actions = listen<{ action: string; key: string }>('meeting-popup-action', ({ payload }) => {
      if (payload.key !== key) return;
      cardShown = false;
      // Don't ask again for the same reason: the call app has to be seen on the mic and leave again, there has
      // to be a fresh 10 minutes of silence, or another full stretch of the time limit.
      if (payload.action !== 'stop') keepGoing();
    });

    const check = async () => {
      try {
        const mic = await invoke<{ supported: boolean; in_use: boolean; apps: string[] }>('meeting_mic_use');
        callAppActive = mic.supported && callAppHoldsMic(mic, readWorkspace('meetingDetect')?.mutedApps ?? []);
        if (callAppActive) {
          seenCallApp = true;
          releasedAt = null;
        } else if (mic.supported && seenCallApp && releasedAt === null) {
          releasedAt = Date.now();
        }
      } catch {
        callAppActive = false;
      }
      let lastMicSound = lastMicLine;
      let lastCallSound = lastCallLine;
      try {
        const live = await invoke<{ last_mic_sound: number | null; last_call_sound: number | null }>('meeting_audio_activity');
        lastMicSound = Math.max(lastMicSound ?? 0, live.last_mic_sound ?? 0) || null;
        lastCallSound = Math.max(lastCallSound ?? 0, live.last_call_sound ?? 0) || null;
      } catch {
        // Older build or no levels: the transcript lines decide.
      }
      const now = Date.now();

      if (cardShown) {
        // The call came back (sound from the other side, or the call app took the mic again): not over after all.
        if (callAppActive || (lastCallSound !== null && lastCallSound > cardShownAt)) {
          hideCard();
          keepGoing();
        }
        return;
      }
      const end = readWorkspace('pendingEvent')?.end;
      const reason = endReason({
        now,
        startedAt,
        lastMicSound,
        lastCallSound,
        callAppActive,
        seenCallApp,
        callAppReleasedAt: releasedAt,
        calendarEnd: end ? new Date(end).getTime() : null,
        keptAt,
        maxHours: readWorkspace('autoStop').maxHours,
      });
      if (!reason) return;
      cardShown = true;
      cardShownAt = now;
      try {
        await invoke('meeting_popup_show', {
          meeting: {
            key,
            kind: 'ending',
            countdownSecs: 30,
            title: 'Looks like your meeting ended',
            people: reason,
            start: new Date(now).toISOString(),
            end: new Date(now).toISOString(),
          },
        });
      } catch {
        cardShown = false;
        keptAt = Date.now();
        void osNotify('Is your meeting over?', `${reason} Minuet is still recording.`);
      }
    };
    const timer = setInterval(() => void check(), 5_000);

    return () => {
      clearInterval(timer);
      hideCard();
      void speech.then((unlisten) => unlisten());
      void actions.then((unlisten) => unlisten());
    };
  }, [isRecording, isPaused]);

  // A later meeting contradicted an earlier decision: say so right away, with a link to the meeting.
  useEffect(() => {
    const onConflict = (event: Event) => {
      const found = (event as CustomEvent<DecisionConflict[]>).detail ?? [];
      const first = found[0];
      if (!first) return;
      const more = found.length > 1 ? ` (+${found.length - 1} more)` : '';
      void notifyUser('agents', {
        title: 'A decision changed',
        body: `${first.why}${more}. Earlier: ${first.earlier.title}.`,
        duration: 15_000,
        action: { label: 'Open', onClick: () => router.push(`/meeting-details?id=${first.meetingId}`) },
      });
    };
    window.addEventListener('minuet-decision-conflict', onConflict);
    return () => window.removeEventListener('minuet-decision-conflict', onConflict);
  }, [router]);

  // The slide catcher (Rust) keeps a picture and its text; it joins the live notes like a manual snapshot.
  useEffect(() => {
    const stop = listen<{ snapshot: Snapshot; replaces: string | null }>('slide-caught', async ({ payload }) => {
      await updateWorkspace('liveNotes', (live) => {
        const base = live ?? { text: '', startedAt: new Date().toISOString() };
        const kept = (base.snapshots ?? []).filter((s) => s.id !== payload.replaces);
        return { ...base, snapshots: [...kept, payload.snapshot] };
      });
    });
    // Rondo captions: screens caught during the call join the meeting the call is saved as.
    const tapState = listen<{ state: string }>('rondo-tap-state', ({ payload }) => {
      if (['connecting', 'live', 'reconnecting', 'saving'].includes(payload.state)) rondoCallOpen = true;
      else if (payload.state === 'error') rondoCallOpen = false;
      // "ended" with nothing said saves no meeting; the saved event below closes it otherwise.
      else if (payload.state === 'ended') window.setTimeout(() => (rondoCallOpen = false), 5_000);
    });
    const tapSaved = listen<{ meetingId: string }>('rondo-tap-saved', async ({ payload }) => {
      await moveLiveNotesTo(payload.meetingId);
      rondoCallOpen = false;
    });
    // The floating timer's "Check mic" opens Minuet on its recording settings.
    const page = listen<string>('open-page', ({ payload }) => {
      if (payload.startsWith('/')) router.push(payload);
    });
    // A quick note typed into the floating recording timer: added to My notes with the time it was written.
    const note = listen<{ text: string; at_secs: number }>('quick-note', async ({ payload }) => {
      const text = payload.text.trim();
      if (!text) return;
      const m = Math.floor(payload.at_secs / 60);
      const stamp = `${Math.floor(m / 60) > 0 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}` : m}:${String(Math.floor(payload.at_secs % 60)).padStart(2, '0')}`;
      await updateWorkspace('liveNotes', (live) => {
        const base = live ?? { text: '', startedAt: new Date().toISOString() };
        const line = `- ${text} (${stamp})`;
        return { ...base, text: base.text.trim() ? `${base.text.replace(/\s+$/, '')}\n${line}` : line };
      });
    });
    return () => {
      void stop.then((unlisten) => unlisten());
      void tapState.then((unlisten) => unlisten());
      void tapSaved.then((unlisten) => unlisten());
      void note.then((unlisten) => unlisten());
      void page.then((unlisten) => unlisten());
    };
  }, [router]);

  // A recording from a calendar meeting: no more voices than the people invited (plus one).
  useEffect(() => {
    if (isRecording) void expectVoicesNow();
  }, [isRecording]);

  // Once notes are running, the card has done its job.
  useEffect(() => {
    if (isRecording && popupKeyRef.current) {
      const key = popupKeyRef.current;
      popupKeyRef.current = null;
      void invoke('meeting_popup_hide', { key }).catch(() => undefined);
    }
  }, [isRecording]);

  return null;
}
