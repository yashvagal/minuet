'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Image from 'next/image';
import { ArrowDownCircle, Loader2, RefreshCw, X } from 'lucide-react';
import { openExternal } from '@/components/workspace/CalendarConnect';
import { isMac } from '@/lib/platform';
import { useInstallUpdate } from './useInstallUpdate';

const RELEASES_URL = 'https://minuet.studiko.app/releases';

/**
 * Until Minuet is signed with an Apple developer account, each Mac update looks like a new app to the Keychain,
 * so macOS asks once whether Minuet may use its key. Deny leaves meetings locked (not lost) until it's allowed.
 */
export function MacKeychainNote({ className = '' }: { className?: string }) {
  if (!isMac()) return null;
  return (
    <p className={`rounded-lg border border-honey/60 bg-honey/15 px-3 py-2 text-left text-xs leading-relaxed text-gray-700 ${className}`}>
      After it restarts, your Mac asks once whether Minuet can use its key in your Keychain. Choose{' '}
      <b className="font-semibold text-ink">Always Allow</b> so your meetings open. Your Mac password may be needed.
    </p>
  );
}

function whenLabel(at: number): string {
  const date = new Date(at);
  const sameDay = date.toDateString() === new Date().toDateString();
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return sameDay ? `today at ${time}` : `${date.toLocaleDateString([], { weekday: 'long' })} at ${time}`;
}

function ProgressBar({ percentage }: { percentage: number }) {
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-gray-200" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percentage)}>
      <div className="h-2 rounded-full bg-moss transition-[width] duration-300 ease-out" style={{ width: `${Math.min(100, percentage)}%` }} />
    </div>
  );
}

/**
 * The update offer: a card that stays in the top-right corner until the user updates or picks Later. Bigger than a
 * toast on purpose, so nobody stays on an old version by missing it.
 */
export function UpdateCard({
  version,
  requiredAt,
  recording,
  onLater,
}: {
  version: string;
  requiredAt: number | null;
  recording: boolean;
  onLater: () => void;
}) {
  const { state, progress, error, install } = useInstallUpdate(version);
  const busy = state === 'downloading' || state === 'restarting';

  return (
    <section
      role="dialog"
      aria-labelledby="update-card-title"
      className="fixed right-4 top-4 z-[60] w-[min(380px,calc(100vw-2rem))] rounded-2xl border border-gray-200 bg-white p-5 shadow-[0_12px_40px_rgba(30,42,33,0.18)] motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-2"
    >
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-sage">
          <ArrowDownCircle className="h-5 w-5 text-moss" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="update-card-title" className="font-display text-[18px] font-bold leading-tight tracking-[-0.01em] text-ink">
            Minuet {version} is ready
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-gray-600">
            {recording
              ? 'You can update as soon as this recording ends. It takes under a minute.'
              : 'Restart to update. It takes under a minute, and your meetings and settings stay as they are.'}
          </p>
          {requiredAt && !recording && (
            <p className="mt-2 text-xs font-medium text-gray-700">Needed to keep using Minuet from {whenLabel(requiredAt)}.</p>
          )}
        </div>
        {!busy && (
          <button type="button" onClick={onLater} className="-mr-1 -mt-1 rounded-md p-1 text-gray-500 hover:bg-gray-100 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss" aria-label="Remind me later">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>

      <MacKeychainNote className="mt-3" />

      {state === 'downloading' && progress && (
        <div className="mt-4 space-y-1">
          <ProgressBar percentage={progress.percentage} />
          <p className="text-xs text-gray-500">Downloading, {Math.round(progress.percentage)}%. Minuet restarts by itself.</p>
        </div>
      )}
      {state === 'error' && error && <p className="mt-3 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-800">{error}</p>}

      <div className="mt-4 flex items-center gap-2">
        <button
          type="button"
          onClick={() => void install()}
          disabled={busy || recording}
          className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-full bg-ink px-4 text-sm font-semibold text-white hover:bg-moss disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss focus-visible:ring-offset-2"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
          {state === 'restarting' ? 'Restarting' : state === 'downloading' ? 'Updating' : state === 'error' ? 'Try again' : 'Update and restart'}
        </button>
        {!busy && (
          <button type="button" onClick={onLater} className="h-10 rounded-full px-4 text-sm font-medium text-gray-700 hover:bg-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss">
            Later
          </button>
        )}
      </div>
      <button type="button" onClick={() => void openExternal(RELEASES_URL)} className="mt-3 text-xs text-gray-500 underline underline-offset-2 hover:text-ink">
        What&apos;s new
      </button>
    </section>
  );
}

/**
 * Full-window screen when the update is required: the release said so, or it was ignored past the grace period.
 * Never shown during a recording. If installing fails, the user can get the installer from the website, and after a
 * failure can keep working for an hour, so a broken update can never lock anyone out of their notes.
 */
export function UpdateRequiredScreen({
  version,
  reason,
  onSnooze,
}: {
  version: string;
  reason: 'required' | 'waited';
  onSnooze: () => void;
}) {
  const { state, progress, error, failures, install } = useInstallUpdate(version);
  const busy = state === 'downloading' || state === 'restarting';
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [downloadUrl] = useState(() => `https://minuet.studiko.app/download/${isMac() ? 'mac' : 'windows'}`);

  const [host, setHost] = useState<HTMLElement | null>(null);

  // The rest of the app can't be clicked, tabbed to or read by a screen reader while this is up.
  useEffect(() => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    const others = Array.from(document.body.children).filter((child) => child !== el && !child.hasAttribute('inert'));
    others.forEach((child) => child.setAttribute('inert', ''));
    document.body.classList.add('mn-update-blocking');
    setHost(el);
    return () => {
      document.body.classList.remove('mn-update-blocking');
      others.forEach((child) => child.removeAttribute('inert'));
      el.remove();
    };
  }, []);

  useEffect(() => {
    if (host) buttonRef.current?.focus();
  }, [host]);

  if (!host) return null;
  return createPortal(
    <div role="alertdialog" aria-modal="true" aria-labelledby="update-required-title" aria-describedby="update-required-body" className="fixed inset-0 z-[200] flex items-center justify-center bg-paper px-4">
      <div className="w-full max-w-md text-center">
        <Image src="/minuet-mark.svg" alt="" width={56} height={56} className="mx-auto mb-6" priority />
        <h1 id="update-required-title" className="font-display text-[32px] font-extrabold leading-[1.05] tracking-[-0.03em] text-ink [text-wrap:balance]">
          Update Minuet to keep going
        </h1>
        <p id="update-required-body" className="mx-auto mt-3 max-w-sm text-[15px] leading-relaxed text-gray-600 [text-wrap:balance]">
          {reason === 'required'
            ? `Minuet ${version} has fixes this version needs. Updating takes under a minute.`
            : `Minuet ${version} has been ready for two days. Updating takes under a minute.`}{' '}
          Your meetings, notes and settings stay as they are.
        </p>

        <MacKeychainNote className="mx-auto mt-5 max-w-sm" />

        <div className="mx-auto mt-8 max-w-xs">
          <button
            ref={buttonRef}
            type="button"
            onClick={() => void install()}
            disabled={busy}
            className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-ink px-6 text-[15px] font-semibold text-white hover:bg-moss disabled:cursor-not-allowed disabled:opacity-70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss focus-visible:ring-offset-2 focus-visible:ring-offset-paper"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
            {state === 'restarting' ? 'Restarting' : state === 'downloading' ? 'Updating' : state === 'error' ? 'Try again' : `Update to ${version}`}
          </button>
          {state === 'downloading' && progress && (
            <div className="mt-4 space-y-1 text-left">
              <ProgressBar percentage={progress.percentage} />
              <p className="text-xs text-gray-500">Downloading, {Math.round(progress.percentage)}%. Minuet restarts by itself.</p>
            </div>
          )}
        </div>

        {state === 'error' && error && (
          <div className="mx-auto mt-5 max-w-sm space-y-3">
            <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-left text-sm text-red-800">{error}</p>
            <p className="text-sm text-gray-600">
              Still stuck?{' '}
              <button type="button" onClick={() => void openExternal(downloadUrl)} className="font-medium text-moss underline underline-offset-2 hover:text-ink">
                Download the new version from the website
              </button>{' '}
              and install it over this one.
            </p>
            {failures > 0 && (
              <button type="button" onClick={onSnooze} className="text-sm text-gray-500 underline underline-offset-2 hover:text-ink">
                Use this version for one more hour
              </button>
            )}
          </div>
        )}
      </div>
    </div>,
    host,
  );
}
