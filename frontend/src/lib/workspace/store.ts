'use client';

import { useEffect, useState } from 'react';
import type { Store } from '@tauri-apps/plugin-store';

/**
 * Everything the Granola-style features keep (calendar links, folders, chats, agent results, action items)
 * lives in one JSON file in the app data folder, on this computer only.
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
  calendarPromptSeen: boolean;
  /** The notepad while a recording runs; attached to the meeting once it is saved. */
  liveNotes: { text: string; startedAt: string } | null;
  /** Your own notes per meeting (the notepad), separate from the AI summary. */
  myNotes: Record<string, string>;
  privacy: import('./types').PrivacySettings;
  profile: import('./types').Profile;
  sharing: import('./types').SharingSettings;
  /** Meetings already announced with a "notes ready" notification. */
  notesReadyNotified: string[];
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
  calendarPromptSeen: false,
  liveNotes: null,
  myNotes: {},
  privacy: { allowCloudAI: false, redactForCloud: true, transcriptRetentionDays: 0, lastPurgeAt: null },
  profile: { name: '', role: '', company: '', about: '' },
  sharing: { slackWebhook: '', webhooks: [], notifiedMeetings: [] },
  notesReadyNotified: [],
};

type Key = keyof WorkspaceData;
type Listener = () => void;

let storePromise: Promise<Store | null> | null = null;
const cache: Partial<WorkspaceData> = {};
const listeners = new Map<Key, Set<Listener>>();
let loaded = false;

async function getStore(): Promise<Store | null> {
  if (!storePromise) {
    storePromise = import('@tauri-apps/plugin-store')
      .then(({ load }) => load(FILE, { autoSave: 200, defaults: {} }))
      .catch((error) => {
        console.error('Workspace store unavailable, keeping data in memory only', error);
        return null;
      });
  }
  return storePromise;
}

export async function loadWorkspace(): Promise<void> {
  if (loaded) return;
  const store = await getStore();
  if (store) {
    for (const key of Object.keys(DEFAULTS) as Key[]) {
      const value = await store.get(key);
      if (value !== undefined && value !== null) {
        (cache as Record<Key, unknown>)[key] = value;
      }
    }
  }
  loaded = true;
  for (const set of Array.from(listeners.values())) set.forEach((listener) => listener());
}

export function readWorkspace<K extends Key>(key: K): WorkspaceData[K] {
  const value = cache[key];
  return (value === undefined ? DEFAULTS[key] : value) as WorkspaceData[K];
}

export async function writeWorkspace<K extends Key>(key: K, value: WorkspaceData[K]): Promise<void> {
  cache[key] = value;
  listeners.get(key)?.forEach((listener) => listener());
  const store = await getStore();
  if (store) await store.set(key, value);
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
