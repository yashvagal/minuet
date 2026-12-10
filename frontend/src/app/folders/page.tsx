'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Folder as FolderIcon, MessageSquare, Plus, Trash2, X } from 'lucide-react';
import { PageShell } from '@/components/workspace/PageShell';
import { AskPanel } from '@/components/workspace/AskPanel';
import { ShareFolderButton } from '@/components/workspace/ShareFolderButton';
import { Input } from '@/components/ui/input';
import { listMeetings } from '@/lib/workspace/ai';
import { newId, updateWorkspace, useWorkspace } from '@/lib/workspace/store';
import type { MeetingListItem } from '@/lib/workspace/types';

export default function FoldersPage() {
  const router = useRouter();
  const [folders] = useWorkspace('folders');
  const [meetings, setMeetings] = useState<MeetingListItem[]>([]);
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    listMeetings().then(setMeetings).catch(() => setMeetings([]));
  }, []);
  useEffect(() => {
    if (!selected && folders[0]) setSelected(folders[0].id);
  }, [folders, selected]);

  const create = async () => {
    if (!name.trim()) return;
    const folder = { id: newId('fld'), name: name.trim(), meetingIds: [], createdAt: new Date().toISOString() };
    await updateWorkspace('folders', (list) => [...list, folder]);
    setName('');
    setSelected(folder.id);
  };

  const folder = folders.find((f) => f.id === selected) ?? null;
  const inFolder = folder ? meetings.filter((m) => folder.meetingIds.includes(m.id)) : [];
  const notInFolder = folder ? meetings.filter((m) => !folder.meetingIds.includes(m.id)) : [];

  const setMembership = (meetingId: string, add: boolean) =>
    updateWorkspace('folders', (list) =>
      list.map((f) => (f.id === selected ? { ...f, meetingIds: add ? [...f.meetingIds, meetingId] : f.meetingIds.filter((id) => id !== meetingId) } : f))
    );

  return (
    <PageShell title="Folders" description="Group meetings by project, client or deal, then ask questions across just that folder.">
      <div className="grid gap-4 md:grid-cols-[14rem_1fr]">
        <div className="space-y-2">
          {folders.map((f) => (
            <button
              key={f.id}
              onClick={() => {
                setSelected(f.id);
                setAsking(false);
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm ${selected === f.id ? 'bg-ink text-paper' : 'bg-white text-gray-800 hover:bg-gray-100'}`}
            >
              <FolderIcon className="h-4 w-4 shrink-0" />
              <span className="flex-1 truncate">{f.name}</span>
              <span className="text-xs opacity-70">{f.meetingIds.length}</span>
            </button>
          ))}
          <div className="flex gap-2 pt-2">
            <Input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create()} placeholder="New folder" aria-label="New folder name" />
            <button
              onClick={create}
              disabled={!name.trim()}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-ink px-3.5 text-sm font-semibold text-paper hover:bg-moss focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-gray-500"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add
            </button>
          </div>
        </div>

        {folder ? (
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <h2 className="flex-1 text-lg font-semibold text-gray-900">{folder.name}</h2>
              <button onClick={() => setAsking((v) => !v)} className="inline-flex items-center gap-1.5 rounded-md border border-gray-200 bg-white px-3 py-1.5 text-xs text-gray-700 hover:border-gray-300">
                <MessageSquare className="h-3.5 w-3.5" /> Ask this folder
              </button>
              <ShareFolderButton folder={folder} />
              <button
                onClick={() => {
                  updateWorkspace('folders', (list) => list.filter((f) => f.id !== folder.id));
                  setSelected(null);
                }}
                className="rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
                aria-label="Delete folder"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
            {asking && (
              <div className="rounded-xl border border-gray-200 bg-white p-4">
                <AskPanel scope={{ kind: 'folder', folderId: folder.id }} compact />
              </div>
            )}
            <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
              {inFolder.length === 0 && <li className="px-4 py-4 text-sm text-gray-500">No meetings here yet. Add some below, or from a meeting's page.</li>}
              {inFolder.map((m) => (
                <li key={m.id} className="flex items-center gap-3 px-4 py-2.5">
                  <button onClick={() => router.push(`/meeting-details?id=${m.id}`)} className="min-w-0 flex-1 truncate text-left text-sm text-gray-900 hover:underline">
                    {m.title}
                  </button>
                  <span className="text-xs text-gray-500">{new Date(m.started_at).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
                  <button onClick={() => setMembership(m.id, false)} className="rounded p-1 text-gray-400 hover:text-gray-700" aria-label={`Remove ${m.title}`}>
                    <X className="h-4 w-4" />
                  </button>
                </li>
              ))}
            </ul>
            {notInFolder.length > 0 && (
              <details className="rounded-xl border border-gray-200 bg-white">
                <summary className="cursor-pointer px-4 py-2.5 text-sm text-gray-700">Add meetings</summary>
                <ul className="max-h-80 divide-y divide-gray-100 overflow-y-auto">
                  {notInFolder.slice(0, 200).map((m) => (
                    <li key={m.id} className="flex items-center gap-3 px-4 py-2">
                      <span className="min-w-0 flex-1 truncate text-sm text-gray-800">{m.title}</span>
                      <span className="text-xs text-gray-500">{new Date(m.started_at).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
                      <button onClick={() => setMembership(m.id, true)} className="rounded border border-gray-200 px-2 py-0.5 text-xs text-gray-700 hover:border-gray-300">
                        Add
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        ) : (
          <div className="rounded-xl border border-gray-200 bg-white p-6 text-sm text-gray-600">Create a folder to start grouping meetings.</div>
        )}
      </div>
    </PageShell>
  );
}
