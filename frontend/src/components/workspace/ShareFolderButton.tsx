'use client';

import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { Check, Copy, Link2, Loader2, RefreshCw, Share2 } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { loadMeeting } from '@/lib/workspace/ai';
import { readWorkspace, updateWorkspace, useWorkspace } from '@/lib/workspace/store';
import type { Folder } from '@/lib/workspace/types';

const dateLabel = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString([], { weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' });
};

/**
 * Share a folder as one link: a page listing each meeting's shared notes. Notes only, never transcripts. Meetings
 * without notes are left out. Stop sharing takes the list down, plus the meeting pages this created (meetings
 * shared on their own before keep their links).
 */
export function ShareFolderButton({ folder }: { folder: Folder }) {
  const [shared, setShared] = useWorkspace('sharedFolders');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<'share' | 'stop' | null>(null);
  const [progress, setProgress] = useState('');
  const [copied, setCopied] = useState(false);
  const entry = shared[folder.id];

  const publish = async () => {
    setBusy('share');
    try {
      const links = { ...readWorkspace('sharedLinks') };
      const added = new Set(entry?.added ?? []);
      const urls: string[] = [];
      let skipped = 0;
      for (const [i, meetingId] of folder.meetingIds.entries()) {
        setProgress(`Sharing ${i + 1} of ${folder.meetingIds.length}`);
        const bundle = await loadMeeting(meetingId).catch(() => null);
        const markdown = bundle?.summary_markdown?.trim();
        if (!bundle || !markdown) {
          skipped += 1;
          continue;
        }
        if (!links[meetingId]) added.add(meetingId);
        const url = await invoke<string>('share_meeting_link', {
          meetingId,
          title: bundle.title || 'Meeting notes',
          date: dateLabel(bundle.started_at),
          markdown,
        });
        links[meetingId] = url;
        urls.push(url);
      }
      if (urls.length === 0) throw new Error('None of these meetings have notes yet.');
      const url = await invoke<string>('share_folder_link', { folderKey: folder.id, title: folder.name, shareUrls: urls });
      await updateWorkspace('sharedLinks', () => links);
      await setShared({ ...shared, [folder.id]: { url, added: Array.from(added) } });
      await navigator.clipboard.writeText(url).catch(() => undefined);
      toast.success(entry ? 'Shared folder updated' : 'Folder link copied', {
        description: `${urls.length} meeting${urls.length === 1 ? '' : 's'} on the page${skipped ? `, ${skipped} without notes left out` : ''}.`,
      });
    } catch (error) {
      toast.error(`Couldn't share the folder: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(null);
      setProgress('');
    }
  };

  const stop = async () => {
    if (!entry) return;
    setBusy('stop');
    try {
      await invoke('unshare_folder_link', { folderKey: folder.id });
      const links = { ...readWorkspace('sharedLinks') };
      for (const meetingId of entry.added) {
        await invoke('unshare_meeting_link', { meetingId }).catch(() => undefined);
        delete links[meetingId];
      }
      await updateWorkspace('sharedLinks', () => links);
      const next = { ...shared };
      delete next[folder.id];
      await setShared(next);
      toast.success('Stopped sharing the folder', { description: 'Its link no longer works.' });
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy(null);
    }
  };

  const copy = async () => {
    if (!entry) return;
    await navigator.clipboard.writeText(entry.url);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={folder.meetingIds.length === 0}
          className="inline-flex items-center gap-1.5 rounded-md border border-gray-200 bg-white px-3 py-1.5 text-xs text-gray-700 hover:border-gray-300 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss"
        >
          {entry ? <Link2 className="h-3.5 w-3.5 text-moss" aria-hidden="true" /> : <Share2 className="h-3.5 w-3.5" aria-hidden="true" />}
          {entry ? 'Shared' : 'Share folder'}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[22rem] p-4">
        <p className="text-sm font-semibold text-ink">Share this folder</p>
        <p className="mt-1 text-[13px] leading-5 text-gray-600">
          One link to a page listing every meeting in the folder, each opening its notes. Notes only; transcripts and recordings stay on this computer.
        </p>
        {entry ? (
          <>
            <div className="mt-3 flex items-center gap-2 rounded-lg border border-gray-200 bg-paper px-2.5 py-2">
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-gray-700" title={entry.url}>{entry.url.replace(/^https:\/\//, '')}</span>
              <button type="button" onClick={copy} className="flex h-7 w-7 flex-none items-center justify-center rounded-md text-gray-600 hover:bg-gray-100 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss" aria-label="Copy link">
                {copied ? <Check className="h-4 w-4 text-moss" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
              </button>
            </div>
            <div className="mt-3 flex gap-2">
              <button type="button" onClick={publish} disabled={busy !== null} className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md border border-gray-200 px-3 py-1.5 text-sm hover:border-gray-300 disabled:opacity-60">
                {busy === 'share' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />} Update page
              </button>
              <button type="button" onClick={stop} disabled={busy !== null} className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md border border-gray-200 px-3 py-1.5 text-sm text-red-700 hover:bg-red-50 disabled:opacity-60">
                {busy === 'stop' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />} Stop sharing
              </button>
            </div>
            <p className="mt-2 text-xs text-gray-500">{progress || 'Meetings added to the folder, or notes edited, show after Update page.'}</p>
          </>
        ) : (
          <>
            <button type="button" onClick={publish} disabled={busy !== null} className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-md bg-ink px-3 py-2 text-sm font-medium text-white hover:bg-moss disabled:opacity-60">
              {busy === 'share' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Link2 className="h-4 w-4" aria-hidden="true" />}
              {busy === 'share' ? progress || 'Sharing' : 'Create link and copy'}
            </button>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
