'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Copy, Keyboard } from 'lucide-react';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/switch';
import { Input } from '@/components/ui/input';

interface DictationSettingsValue {
  enabled: boolean;
  shortcut: string;
  auto_paste: boolean;
}

interface DictationStatus {
  phase: 'idle' | 'starting' | 'recording' | 'transcribing';
  registered_shortcut: string | null;
  error: string | null;
}

interface DictationEntry {
  text: string;
  at: string;
}

const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent);

const PRESETS = isMac
  ? ['alt+space', 'ctrl+alt+space', 'ctrl+shift+space']
  : ['ctrl+space', 'ctrl+shift+space', 'ctrl+alt+space'];

/** "ctrl+shift+space" -> "Ctrl + Shift + Space" (Option on macOS). */
function prettyShortcut(shortcut: string): string {
  return shortcut
    .split('+')
    .map((part) => {
      const p = part.trim().toLowerCase();
      if (p === 'alt' || p === 'option') return isMac ? 'Option' : 'Alt';
      if (p === 'ctrl' || p === 'control') return 'Ctrl';
      if (p === 'cmd' || p === 'super' || p === 'meta' || p === 'command') return isMac ? 'Cmd' : 'Win';
      return p.charAt(0).toUpperCase() + p.slice(1);
    })
    .join(' + ');
}

function timeAgo(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function DictationSettings() {
  const [settings, setSettings] = useState<DictationSettingsValue | null>(null);
  const [status, setStatus] = useState<DictationStatus | null>(null);
  const [history, setHistory] = useState<DictationEntry[]>([]);
  const [customShortcut, setCustomShortcut] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const [s, st, h] = await Promise.all([
          invoke<DictationSettingsValue>('dictation_get_settings'),
          invoke<DictationStatus>('dictation_get_status'),
          invoke<DictationEntry[]>('dictation_get_history'),
        ]);
        setSettings(s);
        setStatus(st);
        setHistory(h);
        if (!PRESETS.includes(s.shortcut)) setCustomShortcut(s.shortcut);
      } catch (e) {
        console.error('Failed to load dictation settings', e);
      }
      unlisten = await listen<DictationEntry>('dictation-completed', (event) => {
        setHistory((prev) => [event.payload, ...prev].slice(0, 10));
      });
    })();
    return () => unlisten?.();
  }, []);

  const save = useCallback(async (next: DictationSettingsValue) => {
    setSettings(next);
    setSaving(true);
    try {
      const st = await invoke<DictationStatus>('dictation_set_settings', { settings: next });
      setStatus(st);
      if (st.error) {
        toast.error(st.error);
      } else {
        toast.success('Dictation updated');
      }
    } catch (e) {
      toast.error(String(e));
    } finally {
      setSaving(false);
    }
  }, []);

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Copied');
    } catch {
      toast.error('Could not copy');
    }
  };

  if (!settings) {
    return <div className="p-4 text-sm text-gray-500">Loading dictation settings...</div>;
  }

  const shortcutLabel = prettyShortcut(settings.shortcut);
  const isCustom = !PRESETS.includes(settings.shortcut);

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-lg font-semibold mb-1">Dictation</h3>
        <p className="text-sm text-gray-600">
          Type with your voice in any app. Hold <b>{shortcutLabel}</b>, speak, and let go. Or tap it once to keep
          listening, and tap again when you are done. It runs on this computer with the model you picked under
          Transcription.
        </p>
      </div>

      <div className="flex items-center justify-between p-4 border rounded-lg">
        <div className="pr-4">
          <div className="font-medium">Turn on dictation</div>
          <div className="text-sm text-gray-600">Listens only while the shortcut is active. Paused during meetings.</div>
        </div>
        <Switch
          checked={settings.enabled}
          disabled={saving}
          onCheckedChange={(enabled) => save({ ...settings, enabled })}
        />
      </div>

      <div className={`p-4 border rounded-lg space-y-3 ${settings.enabled ? '' : 'opacity-50 pointer-events-none'}`}>
        <div className="flex items-center gap-2 font-medium">
          <Keyboard className="h-4 w-4" />
          Shortcut
        </div>
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              disabled={saving}
              onClick={() => save({ ...settings, shortcut: preset })}
              className={`px-3 py-1.5 rounded-md border text-sm transition-colors ${
                settings.shortcut === preset
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'bg-white hover:bg-indigo-50 border-gray-200'
              }`}
            >
              {prettyShortcut(preset)}
            </button>
          ))}
        </div>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (customShortcut.trim()) save({ ...settings, shortcut: customShortcut.trim() });
          }}
        >
          <Input
            value={customShortcut}
            onChange={(e) => setCustomShortcut(e.target.value)}
            placeholder="Custom, for example ctrl+shift+d"
            className={isCustom ? 'border-indigo-600' : ''}
          />
          <button
            type="submit"
            disabled={saving || !customShortcut.trim()}
            className="px-3 rounded-md border text-sm bg-white hover:bg-indigo-50 border-gray-200 disabled:opacity-50"
          >
            Use
          </button>
        </form>
        {status?.error ? (
          <p className="text-sm text-red-600">{status.error}</p>
        ) : status?.registered_shortcut ? (
          <p className="text-sm text-gray-600">Ready. Press {prettyShortcut(status.registered_shortcut)} in any app.</p>
        ) : null}
        {isMac && (
          <p className="text-xs text-gray-500">
            On a Mac, allow Minuet under System Settings, Privacy and Security, Accessibility so it can paste for you.
          </p>
        )}
      </div>

      <div className="flex items-center justify-between p-4 border rounded-lg">
        <div className="pr-4">
          <div className="font-medium">Paste into the app I am using</div>
          <div className="text-sm text-gray-600">
            Off: the text goes on your clipboard instead, ready to paste yourself. On: your clipboard is put back
            after the paste.
          </div>
        </div>
        <Switch
          checked={settings.auto_paste}
          disabled={saving}
          onCheckedChange={(auto_paste) => save({ ...settings, auto_paste })}
        />
      </div>

      <div className="p-4 border rounded-lg">
        <div className="font-medium mb-2">Recent dictations</div>
        {history.length === 0 ? (
          <p className="text-sm text-gray-600">
            Nothing yet. These stay in memory only and clear when you quit Minuet.
          </p>
        ) : (
          <ul className="divide-y">
            {history.map((entry, i) => (
              <li key={`${entry.at}-${i}`} className="py-2 flex items-start gap-3">
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-gray-900 break-words">{entry.text}</p>
                  <p className="text-xs text-gray-500 mt-0.5">{timeAgo(entry.at)}</p>
                </div>
                <button
                  type="button"
                  aria-label="Copy"
                  onClick={() => copy(entry.text)}
                  className="p-1.5 rounded-md hover:bg-gray-100 text-gray-500"
                >
                  <Copy className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
