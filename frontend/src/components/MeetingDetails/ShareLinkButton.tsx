'use client';

import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { Check, Copy, Link2, Loader2, RefreshCw, Share2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useWorkspace } from '@/lib/workspace/store';

/**
 * Share a read-only web page of the notes. Notes only: the transcript and recording stay on this computer.
 * The page lives on Minuet Sync until you stop sharing it.
 */
export function ShareLinkButton({
  meetingId,
  title,
  date,
  getMarkdown,
}: {
  meetingId: string;
  title: string;
  date?: string;
  getMarkdown: () => Promise<string>;
}) {
  const [links, setLinks] = useWorkspace('sharedLinks');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<'share' | 'stop' | null>(null);
  const [copied, setCopied] = useState(false);
  const url = links[meetingId];

  const publish = async () => {
    setBusy('share');
    try {
      const markdown = (await getMarkdown()).trim();
      const link = await invoke<string>('share_meeting_link', {
        meetingId,
        title: title || 'Meeting notes',
        date: date ? new Date(date).toLocaleDateString([], { weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' }) : null,
        markdown,
      });
      await setLinks({ ...links, [meetingId]: link });
      await navigator.clipboard.writeText(link).catch(() => undefined);
      toast.success(url ? 'Shared page updated' : 'Link copied', { description: 'Anyone with the link can read these notes.' });
    } catch (error) {
      toast.error(`Couldn't share: ${String(error)}`);
    } finally {
      setBusy(null);
    }
  };

  const stop = async () => {
    setBusy('stop');
    try {
      await invoke('unshare_meeting_link', { meetingId });
      const next = { ...links };
      delete next[meetingId];
      await setLinks(next);
      toast.success('Stopped sharing', { description: 'The link no longer works.' });
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy(null);
    }
  };

  const copy = async () => {
    if (!url) return;
    await navigator.clipboard.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" title="Share a link to these notes" aria-label="Share a link to these notes">
          {url ? <Link2 className="text-moss" /> : <Share2 />}
          <span className="hidden @[40rem]:inline">{url ? 'Shared' : 'Share'}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[22rem] p-4">
        <p className="text-sm font-semibold text-ink">Share these notes</p>
        <p className="mt-1 text-[13px] leading-5 text-gray-600">
          A read-only web page of the notes. Anyone with the link can read them; the transcript and recording stay on this computer.
        </p>
        {url ? (
          <>
            <div className="mt-3 flex items-center gap-2 rounded-lg border border-gray-200 bg-paper px-2.5 py-2">
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-gray-700" title={url}>{url.replace(/^https:\/\//, '')}</span>
              <button type="button" onClick={copy} className="flex h-7 w-7 flex-none items-center justify-center rounded-md text-gray-600 hover:bg-gray-100 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss" aria-label="Copy link">
                {copied ? <Check className="h-4 w-4 text-moss" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
              </button>
            </div>
            <div className="mt-3 flex gap-2">
              <Button size="sm" variant="outline" className="flex-1" onClick={publish} disabled={busy !== null}>
                {busy === 'share' ? <Loader2 className="animate-spin" /> : <RefreshCw />} Update page
              </Button>
              <Button size="sm" variant="outline" className="flex-1 text-red-700 hover:bg-red-50 hover:text-red-800" onClick={stop} disabled={busy !== null}>
                {busy === 'stop' && <Loader2 className="animate-spin" />} Stop sharing
              </Button>
            </div>
            <p className="mt-2 text-xs text-gray-500">Edits to the notes show on the page after Update page.</p>
          </>
        ) : (
          <Button size="sm" className="mt-3 w-full" onClick={publish} disabled={busy !== null}>
            {busy === 'share' ? <Loader2 className="animate-spin" /> : <Link2 />} Create link and copy
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
