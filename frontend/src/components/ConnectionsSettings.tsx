'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Captions, Copy, ExternalLink, Layers, Sparkles, Send, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { openExternal } from '@/components/workspace/CalendarConnect';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/switch';
import { Input } from '@/components/ui/input';

interface CairnView {
  enabled: boolean;
  token_hint: string | null;
  workspace: string | null;
  include_transcript: boolean;
  base_url: string;
  has_database: boolean;
}

interface SyncView {
  enabled: boolean;
  key_hint: string | null;
  include_transcript: boolean;
  base_url: string;
  connector_url: string;
}

interface ConnectionsView {
  cairn: CairnView;
  sync: SyncView;
}

interface SendAllReport {
  total: number;
  sent: number;
  failed: number;
  last_error: string | null;
}

const errText = (e: unknown) => (typeof e === 'string' ? e : e instanceof Error ? e.message : 'Something went wrong');

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copied`);
  } catch {
    toast.error(`Couldn't copy the ${what.toLowerCase()}`);
  }
}

export function ConnectionsSettings() {
  const [view, setView] = useState<ConnectionsView | null>(null);
  const [tokenDraft, setTokenDraft] = useState('');
  const [workspaceDraft, setWorkspaceDraft] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const load = useCallback(async () => {
    try {
      const v = await invoke<ConnectionsView>('integrations_get_settings');
      setView(v);
      setWorkspaceDraft(v.cairn.workspace ?? '');
    } catch (e) {
      toast.error(`Couldn't load connections: ${errText(e)}`);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const run = async <T,>(label: string, fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(label);
    try {
      return await fn();
    } catch (e) {
      toast.error(errText(e));
      return undefined;
    } finally {
      setBusy(null);
    }
  };

  const saveCairn = (patch: Partial<{ enabled: boolean; include_transcript: boolean }>, token?: string | null) =>
    run('cairn', async () => {
      if (!view) return;
      const v = await invoke<ConnectionsView>('integrations_save_cairn', {
        enabled: patch.enabled ?? view.cairn.enabled,
        token: token === undefined ? null : token,
        workspace: workspaceDraft.trim() || null,
        includeTranscript: patch.include_transcript ?? view.cairn.include_transcript,
      });
      setView(v);
      setTokenDraft('');
      return v;
    });

  const testCairn = () =>
    run('test', async () => {
      const names = await invoke<string[]>('integrations_test_cairn');
      toast.success(names.length ? `Connected. Cairn databases: ${names.slice(0, 4).join(', ')}` : 'Connected to Cairn');
    });

  const turnOnSync = (includeTranscript: boolean) =>
    run('sync', async () => {
      const v = await invoke<ConnectionsView>('integrations_enable_sync', { includeTranscript });
      setView(v);
      toast.success('Minuet Sync is on');
    });

  const setSync = (enabled: boolean, includeTranscript: boolean) =>
    run('sync', async () => {
      if (enabled && !view?.sync.key_hint) return turnOnSync(includeTranscript);
      setView(await invoke<ConnectionsView>('integrations_set_sync_options', { enabled, includeTranscript }));
    });

  const copyKey = () =>
    run('key', async () => {
      await copy(await invoke<string>('integrations_reveal_sync_key'), 'Sync key');
    });

  const copyHeader = () =>
    run('key', async () => {
      await copy(`Bearer ${await invoke<string>('integrations_reveal_sync_key')}`, 'Header value');
    });

  const deleteSync = () =>
    run('delete', async () => {
      setView(await invoke<ConnectionsView>('integrations_delete_sync'));
      setConfirmDelete(false);
      toast.success('Synced meetings deleted from Minuet Sync');
    });

  const sendAll = () =>
    run('all', async () => {
      const r = await invoke<SendAllReport>('integrations_send_all');
      if (r.failed) toast.error(`Sent ${r.sent} of ${r.total}. Last error: ${r.last_error ?? 'unknown'}`);
      else toast.success(`Sent ${r.sent} meeting${r.sent === 1 ? '' : 's'}`);
      load();
    });

  if (!view) return <div className="p-4 text-sm text-gray-500">Loading connections...</div>;

  const { cairn, sync } = view;
  const anyOn = cairn.enabled || sync.enabled;

  return (
    <>

      {/* Cairn */}
      <div className="space-y-4 rounded-xl border border-gray-200 bg-white p-5">
        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="flex items-center gap-2 text-[15px] font-semibold leading-6 text-ink">
              <Layers className="h-4 w-4" />
              Send to Cairn
            </div>
            <div className="mt-0.5 text-sm leading-6 text-gray-600">Each meeting becomes a row in a "Minuet meetings" database, with the summary and to-dos on its page.</div>
          </div>
          <Switch
            className="mt-0.5"
            aria-label="Send to Cairn"
            checked={cairn.enabled}
            disabled={busy !== null || (!cairn.token_hint && !tokenDraft)}
            onCheckedChange={(on) => saveCairn({ enabled: on }, tokenDraft ? tokenDraft : undefined)}
          />
        </div>

        <div className="space-y-2">
          <label className="text-sm font-medium text-ink" htmlFor="cairn-token">
            Cairn API key
          </label>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (tokenDraft.trim()) saveCairn({ enabled: true }, tokenDraft.trim());
            }}
          >
            <Input
              id="cairn-token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={cairn.token_hint ? `Saved (${cairn.token_hint}). Paste a new key to replace it.` : 'ck_...'}
              value={tokenDraft}
              onChange={(e) => setTokenDraft(e.target.value)}
            />
            <button type="submit" disabled={!tokenDraft.trim() || busy !== null} className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-gray-300 bg-white px-4 text-sm font-medium text-ink hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss disabled:opacity-50">
              Save
            </button>
          </form>
          <p className="text-xs text-gray-500">Make one in Cairn: Settings, Connections, new key with write access. A key for one workspace is simplest.</p>
        </div>

        <div className="space-y-2">
          <label className="text-sm font-medium text-ink" htmlFor="cairn-workspace">
            Workspace (only for an "all my workspaces" key)
          </label>
          <Input
            id="cairn-workspace"
            placeholder="e.g. Studiko"
            value={workspaceDraft}
            onChange={(e) => setWorkspaceDraft(e.target.value)}
            onBlur={() => {
              if ((cairn.workspace ?? '') !== workspaceDraft.trim()) saveCairn({});
            }}
          />
        </div>

        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="text-sm font-medium leading-6 text-ink">Include the transcript</div>
            <div className="text-sm leading-6 text-gray-600">Off: summary, notes and action items only. Turn it off for meetings that must not leave this computer word for word.</div>
          </div>
          <Switch className="mt-0.5" aria-label="Include the transcript in Cairn" checked={cairn.include_transcript} disabled={busy !== null || !cairn.token_hint} onCheckedChange={(on) => saveCairn({ include_transcript: on })} />
        </div>

        <button
          type="button"
          onClick={testCairn}
          disabled={!cairn.token_hint || busy !== null}
          className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-gray-300 bg-white px-4 text-sm font-medium text-ink hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss disabled:opacity-50"
        >
          {busy === 'test' ? 'Checking...' : 'Test the key'}
        </button>
      </div>

      {/* Minuet Sync + Claude */}
      <div className="space-y-4 rounded-xl border border-gray-200 bg-white p-5">
        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="flex items-center gap-2 text-[15px] font-semibold leading-6 text-ink">
              <Sparkles className="h-4 w-4" />
              Use your meetings in Claude
            </div>
            <div className="mt-0.5 text-sm leading-6 text-gray-600">
              Minuet Sync keeps a copy of your notes online so Claude can search them on any device, including your phone. No email or password: your sync key is the account.
            </div>
          </div>
          <Switch className="mt-0.5" aria-label="Use your meetings in Claude" checked={sync.enabled} disabled={busy !== null} onCheckedChange={(on) => setSync(on, sync.include_transcript)} />
        </div>

        <div className="flex items-start justify-between gap-6">
          <div>
            <div className="text-sm font-medium leading-6 text-ink">Include the transcript</div>
            <div className="text-sm leading-6 text-gray-600">Lets Claude quote exactly what was said. Off: summary, notes and action items only.</div>
          </div>
          <Switch className="mt-0.5" aria-label="Include the transcript in Minuet Sync" checked={sync.include_transcript} disabled={busy !== null || !sync.key_hint} onCheckedChange={(on) => setSync(sync.enabled, on)} />
        </div>

        {sync.key_hint && (
          <div className="space-y-3 rounded-lg bg-gray-50 p-4 text-sm">
            <div className="font-medium text-ink">Connect Minuet to your Claude account (once)</div>
            <ol className="list-decimal pl-5 space-y-1 text-gray-700">
              <li>
                <button type="button" className="underline decoration-dotted" onClick={() => openExternal('https://claude.ai/settings/connectors')}>
                  Open Claude connectors
                </button>
                , then Add, Add custom connector.
              </li>
              <li>
                Name: Minuet. MCP server URL:{' '}
                <button type="button" className="underline decoration-dotted" onClick={() => copy(sync.connector_url, 'Address')}>
                  {sync.connector_url}
                </button>
              </li>
              <li>Sign-in method: API key. Press Copy sync key below and paste it as the API key (just the key, starting mk_). Leave Send as on Authorization: Bearer, then Add.</li>
            </ol>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => openExternal('https://claude.ai/settings/connectors')}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-gray-300 bg-white px-4 text-sm font-medium text-ink hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss disabled:opacity-50"
              >
                <ExternalLink className="h-3.5 w-3.5" /> Open Claude connectors
              </button>
              <button
                type="button"
                onClick={copyHeader}
                disabled={busy !== null}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-gray-300 bg-white px-4 text-sm font-medium text-ink hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss disabled:opacity-50"
              >
                <Copy className="h-3.5 w-3.5" /> Copy as a header
              </button>
              <button
                type="button"
                onClick={copyKey}
                disabled={busy !== null}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-gray-300 bg-white px-4 text-sm font-medium text-ink hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss disabled:opacity-50"
              >
                <Copy className="h-3.5 w-3.5" /> Copy sync key ({sync.key_hint})
              </button>
              <button
                type="button"
                onClick={() => copy(sync.connector_url, 'Address')}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-gray-300 bg-white px-4 text-sm font-medium text-ink hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss disabled:opacity-50"
              >
                <Copy className="h-3.5 w-3.5" /> Copy address
              </button>
            </div>
            <p className="text-xs text-gray-500">Anyone with this key can read your synced meetings. Keep it private; delete the synced copy below to retire it.</p>
            <div>
              {confirmDelete ? (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-red-700">Delete every synced meeting from Minuet Sync? Meetings on this computer stay.</span>
                  <button type="button" onClick={deleteSync} disabled={busy !== null} className="px-2 py-1 rounded-md text-xs bg-red-600 text-white disabled:opacity-50">
                    Delete
                  </button>
                  <button type="button" onClick={() => setConfirmDelete(false)} className="px-2 py-1 rounded-md text-xs border">
                    Keep
                  </button>
                </div>
              ) : (
                <button type="button" onClick={() => setConfirmDelete(true)} className="inline-flex items-center gap-1.5 text-xs text-red-700 hover:underline">
                  <Trash2 className="h-3.5 w-3.5" /> Delete synced copy and key
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Past meetings */}
      <div className="flex items-start justify-between gap-6 rounded-xl border border-gray-200 bg-white p-5">
        <div className="pr-4">
          <div className="font-medium">Send past meetings</div>
          <div className="mt-0.5 text-sm leading-6 text-gray-600">New meetings go automatically. This sends the ones you already have; meetings sent before are updated, not doubled.</div>
        </div>
        <button
          type="button"
          onClick={sendAll}
          disabled={!anyOn || busy !== null}
          className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-gray-300 bg-white px-4 text-sm font-medium text-ink hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss disabled:opacity-50"
        >
          <Send className="h-3.5 w-3.5" /> {busy === 'all' ? 'Sending...' : 'Send all'}
        </button>
      </div>

      {/* Rondo */}
      <div className="flex items-start justify-between gap-6 rounded-xl border border-gray-200 bg-white p-5">
        <div className="pr-4">
          <div className="flex items-center gap-2 font-medium">
            <Captions className="h-4 w-4" />
            Rondo live captions
          </div>
          <div className="mt-0.5 text-sm leading-6 text-gray-600">Caption your Rondo calls with everyone's real name and save each call here as a meeting. Start it from the call's More menu.</div>
        </div>
        <Link
          href="/rondo"
          className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-gray-300 bg-white px-4 text-sm font-medium text-ink hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss"
        >
          Open
        </Link>
      </div>
    </>
  );
}
