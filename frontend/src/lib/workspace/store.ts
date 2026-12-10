'use client';

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

/**
 * Everything the notes features keep (calendar links, folders, chats, agent results, action items, your notes)
 * lives in one encrypted file in the app data folder, on this computer only (see assistant/workspace_store.rs).
 */
const FILE = 'workspace.json';

export interface WorkspaceData {
  calendar: import('./types').CalendarSettings;
  calendarCache: import('./types').CalendarCache;
  meetingLinks: Record<string, import('./types').MeetingLink>;
  pendingEvent: import('./types').PendingEvent | null;
  folders: import('./types').Folder[];
  chats: Record<string, import('./types').ChatThread>;
  customRecipes: import('./types').Recipe[];
  agentSettings: Record<string, import('./types').AgentSetting>;
  agentRuns: Record<string, Record<string, import('./types').AgentRun>>;
  actionItems: import('./types').ActionItem[];
  dismissedReminders: string[];
  /** The reminder lead moved from 1 to 10 minutes once (Nov 26, 2026). */
  reminderLeadV2: boolean;
  /** ...and back to 1 minute once (Yash, Nov 27, 2026). */
  reminderLeadV3: boolean;
  calendarPromptSeen: boolean;
  /** The guided tour was finished or skipped once. */
  tourSeen: boolean;
  /** The notepad while a recording runs; attached to the meeting once it is saved. */
  liveNotes: { text: string; startedAt: string; snapshots?: Snapshot[] } | null;
  /** Your own notes per meeting (the notepad), separate from the AI summary. */
  myNotes: Record<string, string>;
  /** Screen snapshots taken during each meeting (pictures are kept encrypted by the app). */
  snapshots: Record<string, Snapshot[]>;
  privacy: import('./types').PrivacySettings;
  profile: import('./types').Profile;
  sharing: import('./types').SharingSettings;
  /** Meetings already announced with a "notes ready" notification. */
  notesReadyNotified: string[];
  /** Decisions found in each meeting's notes, for checking later meetings against them. */
  decisionIndex: Record<string, import('./types').DecisionEntry>;
  /** Later decisions that contradict earlier ones. */
  decisionConflicts: import('./types').DecisionConflict[];
  /** Live coaching hints while a meeting records (off unless turned on). */
  coachNudges: boolean;
  /** Offer to stop the recording when the meeting seems over (countdown card), and a hard limit in hours. */
  autoStop: { enabled: boolean; maxHours: number };
  /** Offer to take notes when another app (Zoom, Teams, a browser call...) starts using the mic. */
  meetingDetect: { enabled: boolean; mutedApps: string[] };
  /** Move Minuet into a column beside the call when notes start from a meeting card. */
  dockBesideCall: boolean;
  /** Small always-on-top recording timer while Minuet is in the background. */
  miniRecorder: boolean;
  /** Meetings shared as a read-only web page, by meeting id. */
  sharedLinks: Record<string, string>;
  /** Folders shared as one link: the page, and the meetings that sharing the folder shared (unshared with it). */
  sharedFolders: Record<string, { url: string; added: string[] }>;
  /** Agents run on their own only for meetings after this time (set on first run), so a new build doesn't
   * work through days of old meetings at once. */
  agentsAutoSince: string | null;
  /** With the built-in engine, write section notes while a meeting records so the final notes come faster. */
  liveReading: boolean;
  /** The one-time "free cloud notes" tip was shown. */
  cloudNotesNudged: boolean;
  /** The last notes the user edited by hand: examples of how they like notes written (style only). */
  noteExamples: { meetingId: string; markdown: string; at: string }[];
  /** Meetings Minuet already tried to match to a calendar event on its own. */
  autoLinkTried: string[];
}

export const DEFAULTS: WorkspaceData = {
  calendar: { calla: null, icalFeeds: [], remindMinutesBefore: 1, remindersOn: true },
  calendarCache: { events: [], fetchedAt: null, errors: [] },
  meetingLinks: {},
  pendingEvent: null,
  folders: [],
  chats: {},
  customRecipes: [],
  agentSettings: {},
  agentRuns: {},
  actionItems: [],
  dismissedReminders: [],
  reminderLeadV2: false,
  reminderLeadV3: false,
  calendarPromptSeen: false,
  tourSeen: false,
  liveNotes: null,
  myNotes: {},
  snapshots: {},
  privacy: { allowCloudAI: false, redactForCloud: true, transcriptRetentionDays: 0, lastPurgeAt: null },
  profile: { name: '', role: '', company: '', about: '' },
  sharing: { slackWebhook: '', webhooks: [], notifiedMeetings: [] },
  notesReadyNotified: [],
  decisionIndex: {},
  decisionConflicts: [],
  coachNudges: false,
  autoStop: { enabled: true, maxHours: 3 },
  meetingDetect: { enabled: true, mutedApps: [] },
  dockBesideCall: true,
  miniRecorder: true,
  sharedLinks: {},
  sharedFolders: {},
  agentsAutoSince: null,
  liveReading: true,
  cloudNotesNudged: false,
  noteExamples: [],
  autoLinkTried: [],
};

export type Snapshot = { id: string; at: string; /** Text read from a slide the slide catcher kept. */ text?: string };

type Key = keyof WorkspaceData;
type Listener = () => void;

const cache: Partial<WorkspaceData> = {};
const listeners = new Map<Key, Set<Listener>>();
let loaded = false;
let loading: Promise<void> | null = null;
const pending = new Map<Key, unknown>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

/** The old plain workspace.json from before encryption: moved over once, then emptied. */
async function migratePlainStore(): Promise<Partial<WorkspaceData>> {
  try {
    const { load } = await import('@tauri-apps/plugin-store');
    const store = await load(FILE, { autoSave: false, defaults: {} });
    const found: Partial<WorkspaceData> = {};
    for (const key of Object.keys(DEFAULTS) as Key[]) {
      const value = await store.get(key);
      if (value !== undefined && value !== null) (found as Record<Key, unknown>)[key] = value;
    }
    if (Object.keys(found).length) {
      await invoke('workspace_save', { changes: found });
      await store.clear();
      await store.save();
    }
    return found;
  } catch (error) {
    console.warn('No earlier workspace data to move', error);
    return {};
  }
}

export async function loadWorkspace(): Promise<void> {
  if (loaded) return;
  if (!loading) {
    loading = (async () => {
      let data: Partial<WorkspaceData> = {};
      try {
        data = (await invoke<Partial<WorkspaceData>>('workspace_load')) ?? {};
        if (!Object.keys(data).length) data = await migratePlainStore();
      } catch (error) {
        console.error('Workspace unavailable, keeping data in memory only', error);
      }
      for (const key of Object.keys(DEFAULTS) as Key[]) {
        const value = (data as Record<Key, unknown>)[key];
        if (value !== undefined && value !== null && cache[key] === undefined) (cache as Record<Key, unknown>)[key] = value;
      }
      loaded = true;
      for (const set of Array.from(listeners.values())) set.forEach((listener) => listener());
    })();
  }
  return loading;
}

async function flush(): Promise<void> {
  flushTimer = null;
  if (!pending.size) return;
  const changes = Object.fromEntries(pending);
  pending.clear();
  try {
    await invoke('workspace_save', { changes });
  } catch (error) {
    console.error('Workspace save failed', error);
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => void flush());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flush();
  });
}

export function readWorkspace<K extends Key>(key: K): WorkspaceData[K] {
  const value = cache[key];
  return (value === undefined ? DEFAULTS[key] : value) as WorkspaceData[K];
}

export async function writeWorkspace<K extends Key>(key: K, value: WorkspaceData[K]): Promise<void> {
  cache[key] = value;
  listeners.get(key)?.forEach((listener) => listener());
  pending.set(key, value);
  // Quick edits (typing in the notepad) are batched into one encrypted write.
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => void flush(), 400);
}

export async function updateWorkspace<K extends Key>(
  key: K,
  update: (current: WorkspaceData[K]) => WorkspaceData[K]
): Promise<WorkspaceData[K]> {
  const next = update(readWorkspace(key));
  await writeWorkspace(key, next);
  return next;
}

export function subscribeWorkspace(key: Key, listener: Listener): () => void {
  if (!listeners.has(key)) listeners.set(key, new Set());
  listeners.get(key)!.add(listener);
  return () => listeners.get(key)?.delete(listener);
}

/** React binding: re-renders when the value changes anywhere in the app. */
export function useWorkspace<K extends Key>(key: K): [WorkspaceData[K], (value: WorkspaceData[K]) => Promise<void>] {
  const [value, setValue] = useState<WorkspaceData[K]>(() => readWorkspace(key));
  useEffect(() => {
    const sync = () => setValue(readWorkspace(key));
    const unsubscribe = subscribeWorkspace(key, sync);
    loadWorkspace().then(sync);
    return unsubscribe;
  }, [key]);
  return [value, (next) => writeWorkspace(key, next)];
}

export function newId(prefix: string): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}${random}`;
}

/** Drops what the notes UI keeps for meetings that were erased for good. */
export async function forgetMeetings(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const gone = new Set(ids);
  const keep = <T,>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([id]) => !gone.has(id)));
  await updateWorkspace('myNotes', keep);
  await updateWorkspace('snapshots', keep);
  await updateWorkspace('decisionIndex', keep);
  await updateWorkspace('decisionConflicts', (list) => list.filter((c) => !gone.has(c.meetingId) && !gone.has(c.earlier.meetingId)));
  await updateWorkspace('agentRuns', (runs) => Object.fromEntries(Object.entries(runs).map(([agent, perMeeting]) => [agent, keep(perMeeting)])));
}
