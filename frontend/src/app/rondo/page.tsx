'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { Captions, ClipboardPaste, Loader2, Square, Users } from 'lucide-react';
import { toast } from 'sonner';
import { PageShell } from '@/components/workspace/PageShell';
import { Button } from '@/components/ui/button';
import {
  MB_PER_SPEAKER_HOUR,
  mergeCaption,
  tapCancel,
  tapPending,
  tapPrepare,
  tapStart,
  tapStatus,
  tapStop,
  type TapCaptionEvent,
  type TapSpeaker,
  type TapStateEvent,
  type TapSummary,
} from '@/lib/rondoTap';

const STATE_LABEL: Record<string, string> = {
  connecting: 'Connecting to Rondo...',
  live: 'Live',
  reconnecting: 'Reconnecting...',
  saving: 'Call ended. Saving the meeting...',
  ended: 'Call ended',
  error: 'Stopped',
};

function Card({ children }: { children: React.ReactNode }) {
  return <div className="space-y-4 rounded-xl border border-gray-200 bg-white p-5">{children}</div>;
}

export default function RondoPage() {
  const [pending, setPending] = useState<TapSummary | null>(null);
  const [active, setActive] = useState(false);
  const [state, setState] = useState<string>('');
  const [message, setMessage] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [speakers, setSpeakers] = useState<TapSpeaker[]>([]);
  const [lines, setLines] = useState<TapCaptionEvent[]>([]);
  const [paste, setPaste] = useState('');
  const [busy, setBusy] = useState(false);
  const [heardAudio, setHeardAudio] = useState(false);
  const [liveFor, setLiveFor] = useState(0);
  const bottom = useRef<HTMLDivElement>(null);

  const refresh = useCallback(async () => {
    try {
      const status = await tapStatus();
      setActive(status.active);
      if (status.state) setState(status.state);
      setTitle(status.title);
      setSpeakers(status.speakers);
      if (status.lines.length) {
        setLines(status.lines.map((l) => ({ index: l.index, name: l.name, text: l.text, final: true, start: l.start })));
        setHeardAudio(true);
      }
      if (!status.active) setPending(await tapPending());
    } catch {
      // Not running inside the desktop app.
    }
  }, []);

  useEffect(() => {
    refresh();
    const subs = [
      listen<TapSummary>('rondo-tap-request', (e) => {
        setPending(e.payload);
        setMessage(null);
      }),
      listen<TapStateEvent>('rondo-tap-state', (e) => {
        setState(e.payload.state);
        setMessage(e.payload.message ?? null);
        if (e.payload.speakers) setSpeakers(e.payload.speakers);
        if (e.payload.title) setTitle(e.payload.title);
        if (e.payload.state === 'ended' || e.payload.state === 'error') setActive(false);
      }),
      listen<TapCaptionEvent>('rondo-tap-caption', (e) => {
        setHeardAudio(true);
        setLines((prev) => mergeCaption(prev, e.payload));
      }),
    ];
    return () => {
      subs.forEach((p) => p.then((off) => off()));
    };
  }, [refresh]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [lines]);

  // A hint if Rondo sends nothing: captions only flow once they're switched on in the call.
  useEffect(() => {
    if (state !== 'live') {
      setLiveFor(0);
      return;
    }
    const started = Date.now();
    const t = setInterval(() => setLiveFor(Math.round((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(t);
  }, [state]);

  const start = async () => {
    setBusy(true);
    try {
      const s = await tapStart();
      setPending(null);
      setActive(true);
      setTitle(s.title);
      setLines([]);
      setHeardAudio(false);
      setState('connecting');
      setMessage(null);
    } catch (e) {
      toast.error(String(e));
    } finally {
      setBusy(false);
    }
  };

  const applyPasted = async () => {
    try {
      setPending(await tapPrepare(paste));
      setPaste('');
    } catch (e) {
      toast.error(String(e));
    }
  };

  const decline = async () => {
    await tapCancel().catch(() => undefined);
    setPending(null);
  };

  const costNote = (
    <p className="text-sm leading-6 text-gray-600">
      Each person's audio counts toward Rondo's free monthly video allowance, about {MB_PER_SPEAKER_HOUR} MB per speaker per hour. It only flows while Minuet is connected and captions are on in the call. Speech is turned into text on this computer.
    </p>
  );

  return (
    <PageShell title="Rondo live captions" description="Minuet hears each person in a Rondo call on their own, so captions and the saved meeting have everyone's real name. Nobody else installs anything.">
      <div className="space-y-5">
        {pending && !active && (
          <Card>
            <div className="flex items-center gap-2 text-[15px] font-semibold leading-6 text-ink">
              <Captions className="h-4 w-4" />
              Start captions for "{pending.title}"?
            </div>
            {costNote}
            <div className="flex gap-2">
              <Button onClick={start} disabled={busy}>
                {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Captions className="mr-2 h-4 w-4" />}
                Start captions
              </Button>
              <Button variant="outline" onClick={decline} disabled={busy}>
                Not now
              </Button>
            </div>
          </Card>
        )}

        {(active || state === 'ended' || state === 'error' || state === 'saving') && (
          <Card>
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-2 text-[15px] font-semibold leading-6 text-ink">
                  {active && state === 'live' && <span className="inline-block h-2 w-2 rounded-full bg-[#B3362B]" aria-hidden />}
                  {title || 'Rondo call'}
                </div>
                <div className="mt-0.5 text-sm leading-6 text-gray-600" aria-live="polite">
                  {STATE_LABEL[state] ?? state}
                  {message ? `. ${message}` : ''}
                </div>
              </div>
              {active && (
                <Button variant="outline" onClick={() => tapStop()} disabled={state === 'saving'}>
                  <Square className="mr-2 h-3.5 w-3.5" />
                  Stop and save
                </Button>
              )}
            </div>

            {speakers.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-sm text-gray-600">
                <Users className="h-4 w-4" />
                {speakers.map((s) => (
                  <span key={s.index} className="rounded-full border border-gray-200 px-2.5 py-0.5 text-ink">
                    {s.name || `Speaker ${s.index}`}
                  </span>
                ))}
              </div>
            )}

            {active && state === 'live' && !heardAudio && liveFor >= 20 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
                Connected, but no one has spoken yet. In Rondo, the More menu should show "Live captions (Minuet) On". If it doesn't, tap Live captions, then Open in Minuet.
              </div>
            )}

            <div className="max-h-[50vh] space-y-2 overflow-y-auto">
              {lines.length === 0 && <p className="text-sm text-gray-500">Captions show here as people talk.</p>}
              {lines.map((l, i) => (
                <p key={`${l.index}-${l.start}-${i}`} className={`text-[15px] leading-6 ${l.final ? 'text-ink' : 'text-gray-500'}`}>
                  <span className="font-semibold">{l.name}: </span>
                  {l.text}
                </p>
              ))}
              <div ref={bottom} />
            </div>
          </Card>
        )}

        {!active && (
          <Card>
            <div className="text-[15px] font-semibold leading-6 text-ink">How to start</div>
            <ol className="list-decimal space-y-1 pl-5 text-sm leading-6 text-gray-600">
              <li>Host a call on rondo.studiko.app.</li>
              <li>Open the More menu, tap Live captions (Minuet), then Open in Minuet.</li>
              <li>Minuet comes to the front. Tap Start captions.</li>
              <li>When the host ends the call, Minuet saves it as a meeting and writes the notes.</li>
            </ol>
            {!pending && costNote}
            <div className="space-y-2">
              <label htmlFor="rondo-paste" className="text-sm font-medium text-ink">
                Or paste the connection details from Rondo
              </label>
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (paste.trim()) applyPasted();
                }}
              >
                <input
                  id="rondo-paste"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={paste}
                  onChange={(e) => setPaste(e.target.value)}
                  placeholder='{"url":"wss://rondo.studiko.app/tap/...","token":"..."}'
                  className="h-9 flex-1 rounded-md border border-gray-200 bg-transparent px-3 text-sm text-ink placeholder:text-gray-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400"
                />
                <Button type="submit" variant="outline" disabled={!paste.trim()}>
                  <ClipboardPaste className="mr-2 h-4 w-4" />
                  Use
                </Button>
              </form>
            </div>
          </Card>
        )}
      </div>
    </PageShell>
  );
}
