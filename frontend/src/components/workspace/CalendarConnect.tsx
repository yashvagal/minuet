'use client';

import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { CalendarDays, Check, Loader2, Link2, RefreshCw, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { newId, updateWorkspace, useWorkspace } from '@/lib/workspace/store';
import { refreshCalendar } from '@/lib/workspace/calendar';
import {
  CALLA_BASE_URL,
  detectProvider,
  normalizeFeedUrl,
  pollCallaConnect,
  startCallaConnect,
  type ConnectStart,
} from '@/lib/workspace/calendar/sources';
import type { IcalFeed } from '@/lib/workspace/types';

export async function openExternal(url: string) {
  try {
    await invoke('open_external_url', { url });
  } catch (error) {
    toast.error("Couldn't open your browser", { description: String(error) });
  }
}

type Provider = 'google' | 'outlook' | 'icloud' | 'other';

const PROVIDERS: { id: Provider; name: string; note: string }[] = [
  { id: 'google', name: 'Google Calendar', note: 'Sign in with Google once, through Calla' },
  { id: 'outlook', name: 'Microsoft Outlook', note: 'Outlook.com or Microsoft 365' },
  { id: 'icloud', name: 'Apple iCloud', note: 'iCloud calendars' },
  { id: 'other', name: 'Other calendar', note: 'Any iCal (.ics) link' },
];

const LINK_STEPS: Record<Exclude<Provider, 'google'>, { steps: string[]; openUrl?: string }> = {
  outlook: {
    steps: [
      'Open Outlook on the web: Settings > Calendar > Shared calendars.',
      'Under "Publish a calendar", pick your calendar and "Can view all details", then Publish.',
      'Copy the ICS link and paste it below.',
    ],
    openUrl: 'https://outlook.office.com/calendar/options/calendar/SharedCalendars',
  },
  icloud: {
    steps: [
      'On iPhone: Calendar app > Calendars > tap (i) next to a calendar > turn on Public Calendar > Share Link.',
      'On a Mac: Calendar > right-click the calendar > Share Calendar > Public.',
      'Paste the webcal:// link below.',
    ],
  },
  other: { steps: ['Paste the private iCal (.ics) address from your calendar app.'] },
};

function ProviderIcon({ provider }: { provider: Provider }) {
  const colors: Record<Provider, string> = {
    google: 'bg-blue-50 text-blue-700',
    outlook: 'bg-sky-50 text-sky-700',
    icloud: 'bg-gray-100 text-gray-700',
    other: 'bg-gray-100 text-gray-700',
  };
  const letters: Record<Provider, string> = { google: 'G', outlook: 'O', icloud: '', other: '' };
  return (
    <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-sm font-semibold ${colors[provider]}`}>
      {letters[provider] || <CalendarDays className="h-4 w-4" />}
    </span>
  );
}

export function CalendarConnect({ compact = false }: { compact?: boolean }) {
  const [settings] = useWorkspace('calendar');
  const [cache] = useWorkspace('calendarCache');
  const [open, setOpen] = useState<Provider | null>(null);
  const [connect, setConnect] = useState<ConnectStart | null>(null);
  const [linkUrl, setLinkUrl] = useState('');
  const [linkLabel, setLinkLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => () => {
    if (pollRef.current) clearInterval(pollRef.current);
  }, []);

  const stopPolling = () => {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = null;
  };

  const startGoogle = async () => {
    setOpen('google');
    setBusy(true);
    try {
      const started = await startCallaConnect();
      setConnect(started);
      await openExternal(started.verifyUrl);
      stopPolling();
      pollRef.current = setInterval(async () => {
        try {
          const result = await pollCallaConnect(started.pollToken);
          if (result.status === 'approved') {
            stopPolling();
            await updateWorkspace('calendar', (current) => ({
              ...current,
              calla: {
                apiKey: result.apiKey,
                account: result.userLabel,
                baseUrl: CALLA_BASE_URL,
                connectedAt: new Date().toISOString(),
              },
            }));
            setConnect(null);
            setOpen(null);
            toast.success('Google Calendar connected');
            await refreshCalendar();
          } else if (result.status === 'expired') {
            stopPolling();
            setConnect(null);
            toast.error('That code expired. Press Continue with Google again.');
          }
        } catch {
          // keep polling; a missed poll is fine
        }
      }, 2500);
    } catch (error) {
      toast.error("Couldn't start the Google sign-in", { description: error instanceof Error ? error.message : String(error) });
      setOpen(null);
    } finally {
      setBusy(false);
    }
  };

  const addLink = async (provider: Exclude<Provider, 'google'>) => {
    const url = normalizeFeedUrl(linkUrl);
    if (!/^https:\/\//i.test(url)) {
      toast.error('Paste the full link, starting with https:// or webcal://');
      return;
    }
    setBusy(true);
    const feed: IcalFeed = {
      id: newId('feed'),
      url,
      provider: detectProvider(url) === 'other' ? provider : detectProvider(url),
      label: linkLabel.trim() || PROVIDERS.find((p) => p.id === provider)?.name || 'Calendar',
    };
    await updateWorkspace('calendar', (current) => ({ ...current, icalFeeds: [...current.icalFeeds, feed] }));
    await refreshCalendar();
    setBusy(false);
    setLinkUrl('');
    setLinkLabel('');
    setOpen(null);
    toast.success(`${feed.label} added`);
  };

  const removeFeed = (id: string) =>
    updateWorkspace('calendar', (current) => ({ ...current, icalFeeds: current.icalFeeds.filter((f) => f.id !== id) })).then(refreshCalendar);

  const disconnectCalla = () => updateWorkspace('calendar', (current) => ({ ...current, calla: null })).then(refreshCalendar);

  const connectedCount = (settings.calla ? 1 : 0) + settings.icalFeeds.length;

  return (
    <div className="space-y-4">
      {connectedCount > 0 && (
        <div className="rounded-xl border border-gray-200 bg-white">
          {settings.calla && (
            <div className="flex items-center gap-3 border-b border-gray-100 px-4 py-3 last:border-b-0">
              <ProviderIcon provider="google" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-gray-900">Google Calendar</p>
                <p className="truncate text-xs text-gray-500">All calendars connected to Calla{settings.calla.account ? ` (${settings.calla.account})` : ''}</p>
              </div>
              <Check className="h-4 w-4 text-green-600" aria-label="Connected" />
              <button onClick={disconnectCalla} className="rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700" aria-label="Disconnect Google Calendar">
                <X className="h-4 w-4" />
              </button>
            </div>
          )}
          {settings.icalFeeds.map((feed) => (
            <div key={feed.id} className="flex items-center gap-3 border-b border-gray-100 px-4 py-3 last:border-b-0">
              <ProviderIcon provider={feed.provider} />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-gray-900">{feed.label}</p>
                <p className="truncate text-xs text-gray-500">iCal link</p>
              </div>
              <Check className="h-4 w-4 text-green-600" aria-label="Connected" />
              <button onClick={() => removeFeed(feed.id)} className="rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700" aria-label={`Remove ${feed.label}`}>
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
          {!compact && (
            <div className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs text-gray-500">
              <span>
                {cache.fetchedAt ? `${cache.events.length} events, refreshed ${new Date(cache.fetchedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Not refreshed yet'}
              </span>
              <button onClick={() => refreshCalendar()} className="inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-gray-100">
                <RefreshCw className="h-3.5 w-3.5" /> Refresh
              </button>
            </div>
          )}
        </div>
      )}
      {cache.errors.length > 0 && !compact && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          {cache.errors.map((error) => (
            <p key={error}>{error}</p>
          ))}
        </div>
      )}

      <div className="space-y-2">
        {PROVIDERS.map((provider) => {
          if (provider.id === 'google' && settings.calla) return null;
          const isOpen = open === provider.id;
          return (
            <div key={provider.id} className="rounded-xl border border-gray-200 bg-white">
              <button
                type="button"
                disabled={busy && !isOpen}
                onClick={() => (provider.id === 'google' ? startGoogle() : setOpen(isOpen ? null : provider.id))}
                className="flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left transition-colors hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-gray-900 disabled:opacity-60"
              >
                <ProviderIcon provider={provider.id} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-gray-900">Continue with {provider.name}</span>
                  <span className="block text-xs text-gray-500">{provider.note}</span>
                </span>
                {isOpen && busy && <Loader2 className="h-4 w-4 animate-spin text-gray-500" />}
              </button>

              {isOpen && provider.id === 'google' && connect && (
                <div className="border-t border-gray-100 px-4 py-3 text-sm text-gray-700">
                  <p>Your browser opened Calla. Sign in, check the code matches, and press Allow Minuet.</p>
                  <p className="mt-2 font-mono text-lg tracking-[0.3em] text-gray-900">{connect.code}</p>
                  <div className="mt-2 flex items-center gap-2 text-xs text-gray-500">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> Waiting for you to allow it
                    <button onClick={() => openExternal(connect.verifyUrl)} className="ml-auto underline underline-offset-2 hover:text-gray-800">
                      Open again
                    </button>
                  </div>
                </div>
              )}

              {isOpen && provider.id !== 'google' && (
                <div className="space-y-3 border-t border-gray-100 px-4 py-3">
                  <ol className="list-decimal space-y-1 pl-5 text-xs text-gray-600">
                    {LINK_STEPS[provider.id].steps.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ol>
                  {LINK_STEPS[provider.id].openUrl && (
                    <button onClick={() => openExternal(LINK_STEPS[provider.id as 'outlook'].openUrl!)} className="text-xs text-gray-700 underline underline-offset-2 hover:text-gray-900">
                      Open that page
                    </button>
                  )}
                  <div className="flex gap-2">
                    <div className="relative flex-1">
                      <Link2 className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                      <Input value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} placeholder="https://... or webcal://..." className="pl-8" aria-label="Calendar link" />
                    </div>
                  </div>
                  <Input value={linkLabel} onChange={(e) => setLinkLabel(e.target.value)} placeholder="Name (optional), e.g. Work" aria-label="Calendar name" />
                  <Button onClick={() => addLink(provider.id as Exclude<Provider, 'google'>)} disabled={busy || !linkUrl.trim()} className="w-full bg-gray-900 text-white hover:bg-gray-800">
                    {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Add calendar
                  </Button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <p className="text-xs text-gray-500">Minuet only reads your calendar. Events stay on this computer.</p>
    </div>
  );
}
