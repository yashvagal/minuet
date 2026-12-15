'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Check, Copy, Keyboard, Pencil, Plus, ShieldCheck, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/switch';
import { SettingRow, SettingsPanel } from '@/components/settings/SettingsUI';
import { Input } from '@/components/ui/input';
import { getModelLocation, type ModelLocation } from '@/lib/workspace/privacy';
import { ChoiceSelect } from '@/components/ui/choice-select';

type Style = 'as_spoken' | 'formal' | 'casual' | 'very_casual' | 'code';

interface DictionaryEntry { term: string; sounds_like: string[] }
interface Snippet { trigger: string; text: string }
interface AppStyle { app: string; style: Style }

interface DictationSettingsValue {
  enabled: boolean;
  shortcut: string;
  auto_paste: boolean;
  cleanup: boolean;
  ai_polish: boolean;
  whisper_mode: boolean;
  dictionary: DictionaryEntry[];
  snippets: Snippet[];
  default_style: Style;
  app_styles: AppStyle[];
  edit_enabled: boolean;
  edit_shortcut: string;
  auto_learn: boolean;
  allow_cloud_ai: boolean;
  use_meeting_notes: boolean;
  boost_words?: boolean;
  fast_formatting?: boolean;
}

interface DictationStatus {
  phase: 'idle' | 'starting' | 'recording' | 'transcribing';
  registered_shortcut: string | null;
  registered_edit_shortcut: string | null;
  error: string | null;
}

interface DictationEntry {
  id: string;
  text: string;
  raw: string;
  at: string;
  app: string | null;
  kind: 'dictation' | 'snippet' | 'edit';
  words: number;
  seconds: number;
  polished: boolean;
}

interface DictationStats {
  total_words: number;
  words_this_week: number;
  sessions: number;
  words_per_minute: number;
  streak_days: number;
  top_apps: [string, number][];
  retention_days: number;
  keep_history: boolean;
}

const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent);

const PRESETS = isMac
  ? ['alt+space', 'ctrl+alt+space', 'ctrl+shift+space']
  : ['ctrl+space', 'ctrl+shift+space', 'ctrl+alt+space'];

const STYLE_LABELS: Record<Style, string> = {
  as_spoken: 'As I said it',
  formal: 'Formal',
  casual: 'Casual',
  very_casual: 'Very casual',
  code: 'Code',
};
const STYLE_OPTIONS = (Object.keys(STYLE_LABELS) as Style[]).map((s) => ({ value: s, label: STYLE_LABELS[s] }));

/** "ctrl+shift+space" -> "Ctrl + Shift + Space" (Option on macOS). */
export function prettyShortcut(shortcut: string): string {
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
  const date = new Date(iso);
  const sameDay = date.toDateString() === new Date().toDateString();
  return sameDay
    ? date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function Section({ title, description, children, dim }: { title: string; description?: React.ReactNode; children: React.ReactNode; dim?: boolean }) {
  return (
    <section className={`rounded-xl border border-gray-200 bg-white p-5 ${dim ? 'opacity-50 pointer-events-none' : ''}`}>
      <h3 className="text-[15px] font-semibold leading-6 text-ink">{title}</h3>
      {description && <p className="mt-0.5 text-sm leading-6 text-gray-600">{description}</p>}
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  );
}

type FormatModelStatus = { ready: boolean; downloading: boolean; downloaded_bytes: number; total_bytes: number };

/** The small model that lays out dictation (punctuation, quotes, lists) in about a second, instead of the notes model. */
function FastFormatting({ on, onChange, disabled }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const [status, setStatus] = useState<FormatModelStatus | null>(null);
  const refresh = useCallback(async () => {
    try {
      setStatus(await invoke<FormatModelStatus>('dictation_format_model_status'));
    } catch {
      setStatus(null);
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (!status?.downloading) return;
    const t = window.setInterval(() => void refresh(), 1000);
    return () => window.clearInterval(t);
  }, [status?.downloading, refresh]);

  const download = async () => {
    setStatus((s) => (s ? { ...s, downloading: true, downloaded_bytes: 0 } : s));
    try {
      await invoke('dictation_format_model_download');
      toast.success('Fast formatting is ready');
    } catch (e) {
      toast.error(String(e));
    }
    void refresh();
  };

  const mb = (n: number) => Math.round(n / (1024 * 1024));
  const pct = status && status.total_bytes ? Math.min(100, Math.round((status.downloaded_bytes / status.total_bytes) * 100)) : 0;
  return (
    <div className={`space-y-2 ${disabled ? 'opacity-60' : ''}`}>
      <Row
        title="Fast formatting"
        text="A small model just for dictation adds punctuation, quotes and lists, and keeps only your correction when you change your mind, in about a second. It can't reword what you said. Used when no tone applies; tones still use your summary model."
        checked={on}
        onChange={onChange}
        disabled={disabled}
      />
      {on && status && !status.ready && (
        <div className="flex flex-wrap items-center gap-3 pl-0.5 text-sm">
          {status.downloading ? (
            <>
              <div className="h-1.5 w-40 overflow-hidden rounded-full bg-gray-200" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Formatting model download">
                <div className="h-full bg-moss transition-[width]" style={{ width: `${pct}%` }} />
              </div>
              <span className="text-gray-600 tabular-nums">
                {mb(status.downloaded_bytes)} of {mb(status.total_bytes)} MB
              </span>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={download}
                disabled={disabled}
                className="rounded-full bg-ink px-3 py-1.5 text-sm font-semibold text-white hover:bg-moss disabled:opacity-50"
              >
                Download ({mb(status.total_bytes)} MB)
              </button>
              <span className="text-gray-600">Until then, the summary model formats dictation.</span>
            </>
          )}
        </div>
      )}
      {on && status?.ready && <p className="pl-0.5 text-sm text-gray-600">Downloaded and ready on this computer.</p>}
    </div>
  );
}

function Row({ title, text, checked, onChange, disabled }: { title: string; text: React.ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <SettingRow
      title={title}
      description={text}
      control={<Switch checked={checked} disabled={disabled} onCheckedChange={onChange} aria-label={title} />}
    />
  );
}

export function ShortcutPicker({ value, onChange, disabled, presets }: { value: string; onChange: (v: string) => void; disabled?: boolean; presets: string[] }) {
  const [custom, setCustom] = useState(presets.includes(value) ? '' : value);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {presets.map((preset) => (
          <button
            key={preset}
            type="button"
            disabled={disabled}
            onClick={() => onChange(preset)}
            className={`rounded-full border px-3 py-1.5 text-sm transition-colors ${
              value === preset ? 'border-ink bg-ink text-white' : 'border-gray-200 bg-white hover:border-gray-300'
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
          if (custom.trim()) onChange(custom.trim());
        }}
      >
        <Input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Custom, for example ctrl+shift+d" />
        <button type="submit" disabled={disabled || !custom.trim()} className="rounded-full border border-gray-200 px-4 text-sm hover:border-gray-300 disabled:opacity-50">
          Use
        </button>
      </form>
    </div>
  );
}

export function DictationSettings() {
  const [settings, setSettings] = useState<DictationSettingsValue | null>(null);
  const [status, setStatus] = useState<DictationStatus | null>(null);
  const [history, setHistory] = useState<DictationEntry[]>([]);
  const [stats, setStats] = useState<DictationStats | null>(null);
  const [location, setLocation] = useState<ModelLocation | null>(null);
  const [saving, setSaving] = useState(false);
  const [newTerm, setNewTerm] = useState({ term: '', sounds: '' });
  const [newSnippet, setNewSnippet] = useState({ trigger: '', text: '' });
  const [newApp, setNewApp] = useState<{ app: string; style: Style }>({ app: '', style: 'casual' });
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);

  const refreshHistory = useCallback(async () => {
    try {
      const [h, s] = await Promise.all([
        invoke<DictationEntry[]>('dictation_get_history', { limit: 50 }),
        invoke<DictationStats>('dictation_get_stats'),
      ]);
      setHistory(h);
      setStats(s);
    } catch (e) {
      console.error('Failed to load dictation history', e);
    }
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const [s, st] = await Promise.all([
          invoke<DictationSettingsValue>('dictation_get_settings'),
          invoke<DictationStatus>('dictation_get_status'),
        ]);
        setSettings(s);
        setStatus(st);
      } catch (e) {
        console.error('Failed to load dictation settings', e);
      }
      refreshHistory();
      getModelLocation().then((l) => setLocation(l?.provider ? l : null)).catch(() => setLocation(null));
      unlisten = await listen<DictationEntry>('dictation-completed', () => refreshHistory());
    })();
    return () => unlisten?.();
  }, [refreshHistory]);

  const save = useCallback(async (next: DictationSettingsValue, message = 'Dictation updated') => {
    setSettings(next);
    setSaving(true);
    try {
      const st = await invoke<DictationStatus>('dictation_set_settings', { settings: next });
      setStatus(st);
      if (st.error) toast.error(st.error);
      else if (message) toast.success(message);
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

  const saveCorrection = async () => {
    if (!editing) return;
    try {
      const result = await invoke<{ learned: string[] }>('dictation_correct', { id: editing.id, text: editing.text });
      setEditing(null);
      await refreshHistory();
      const fresh = await invoke<DictationSettingsValue>('dictation_get_settings');
      setSettings(fresh);
      toast.success(result.learned.length ? `Saved. Learned: ${result.learned.join(', ')}` : 'Saved');
    } catch (e) {
      toast.error(String(e));
    }
  };

  const setPrivacy = async (keepHistory: boolean, retentionDays: number) => {
    try {
      await invoke('dictation_set_privacy', { keepHistory, retentionDays });
      await refreshHistory();
    } catch (e) {
      toast.error(String(e));
    }
  };

  if (!settings) {
    return <div className="p-4 text-sm text-gray-500">Loading dictation settings...</div>;
  }

  const off = !settings.enabled;
  const cloudBlocked = location && !location.local && !settings.allow_cloud_ai && location.provider !== 'minuet-cloud';

  return (
    <SettingsPanel
      title="Dictation"
      description={
        <>
          Type with your voice in any app. Hold <b className="font-semibold text-ink">{prettyShortcut(settings.shortcut)}</b>, speak, and let go, or tap it
          once and tap again when you are done. Speech is turned into text on this computer.
        </>
      }
    >

      {stats && stats.sessions > 0 && (
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-gray-200 bg-gray-200 sm:grid-cols-4">
          {[
            ['Words this week', stats.words_this_week.toLocaleString()],
            ['Words per minute', stats.words_per_minute ? String(stats.words_per_minute) : '-'],
            ['Day streak', String(stats.streak_days)],
            ['Top app', stats.top_apps[0]?.[0] ?? '-'],
          ].map(([label, value]) => (
            <div key={label} className="bg-white px-4 py-3">
              <p className="mn-label">{label}</p>
              <p className="mt-1 font-display text-xl font-bold text-ink tabular-nums">{value}</p>
            </div>
          ))}
        </div>
      )}

      <Section title="Shortcuts">
        <Row
          title="Turn on dictation"
          text="Listens only while a shortcut is active. Paused while a meeting records."
          checked={settings.enabled}
          disabled={saving}
          onChange={(enabled) => save({ ...settings, enabled })}
        />
        <div className={off ? 'opacity-50 pointer-events-none space-y-4' : 'space-y-4'}>
          <div>
            <p className="mb-2 flex items-center gap-2 text-sm font-medium text-ink"><Keyboard className="h-4 w-4" /> Dictate</p>
            <ShortcutPicker value={settings.shortcut} presets={PRESETS} disabled={saving} onChange={(shortcut) => save({ ...settings, shortcut })} />
          </div>
          <div className="border-t border-gray-100 pt-4">
            <Row
              title="Edit by voice"
              text={<>Select text in any app, hold <b>{prettyShortcut(settings.edit_shortcut)}</b> and say the change, like &quot;make this friendlier&quot; or &quot;turn this into bullets&quot;. With nothing selected, say what to write.</>}
              checked={settings.edit_enabled}
              disabled={saving}
              onChange={(edit_enabled) => save({ ...settings, edit_enabled })}
            />
            {settings.edit_enabled && (
              <div className="mt-3">
                <ShortcutPicker
                  value={settings.edit_shortcut}
                  presets={isMac ? ['alt+shift+space', 'ctrl+alt+e'] : ['ctrl+shift+space', 'ctrl+alt+e']}
                  disabled={saving}
                  onChange={(edit_shortcut) => save({ ...settings, edit_shortcut })}
                />
                <div className="mt-4">
                  <Row
                    title="Write from my meeting notes"
                    text={<>Select an email, hold <b>{prettyShortcut(settings.edit_shortcut)}</b> and say &quot;reply with what we agreed&quot;. Minuet finds the meeting it&apos;s about and uses its real dates, numbers and promises. Notes stay on this computer unless cloud AI is allowed below.</>}
                    checked={settings.use_meeting_notes ?? true}
                    disabled={saving}
                    onChange={(use_meeting_notes) => save({ ...settings, use_meeting_notes })}
                  />
                </div>
              </div>
            )}
          </div>
          {status?.error ? (
            <p className="text-sm text-red-700">{status.error}</p>
          ) : status?.registered_shortcut ? (
            <p className="text-sm text-gray-600">Ready. Press {prettyShortcut(status.registered_shortcut)} in any app.</p>
          ) : null}
          {isMac && (
            <p className="text-xs text-gray-500">On a Mac, allow Minuet under System Settings, Privacy and Security, Accessibility so it can paste for you.</p>
          )}
        </div>
      </Section>

      <Section title="Cleanup" description="What Minuet fixes before the text lands." dim={off}>
        <Row title="Remove filler words and read spoken punctuation" text='Drops "um" and "uh". Say "comma", "question mark", "new line" or "new paragraph" to add them.' checked={settings.cleanup} onChange={(cleanup) => save({ ...settings, cleanup })} />
        <Row title="Polish with AI" text='Keeps only your correction when you change your mind ("no wait, Friday"), formats lists, fixes names and applies the tone for each app. Uses your summary model; falls back to the plain cleanup if it is slow.' checked={settings.ai_polish} onChange={(ai_polish) => save({ ...settings, ai_polish })} />
        <FastFormatting on={settings.fast_formatting ?? true} disabled={!settings.ai_polish} onChange={(fast_formatting) => save({ ...settings, fast_formatting })} />
        <Row title="Whisper mode" text="Picks up quiet speech, for open offices and late nights." checked={settings.whisper_mode} onChange={(whisper_mode) => save({ ...settings, whisper_mode })} />
        <Row title="Paste into the app I am using" text="Off: the text goes on your clipboard instead. On: your clipboard is put back after the paste." checked={settings.auto_paste} onChange={(auto_paste) => save({ ...settings, auto_paste })} />
        <div className="rounded-lg bg-paper p-3 text-sm">
          <p className="flex items-center gap-2 font-medium text-ink">
            <ShieldCheck className="h-4 w-4 text-moss" />
            {location ? (location.local ? `AI runs on this computer (${location.model})` : location.provider === 'minuet-cloud' ? (settings.allow_cloud_ai ? 'Polish uses your Cloudflare account' : 'Polish runs on this computer; meeting notes use your Cloudflare account') : `Your summary model is a cloud service (${location.provider})`) : 'Pick a summary model in Settings > Summary for AI polish'}
          </p>
          {location && !location.local && (
            <div className="mt-2 flex items-start justify-between gap-4">
              <p className="text-gray-600">
                Polish and edit by voice would send what you say to {location.provider === 'minuet-cloud' ? 'your Cloudflare account' : location.provider}. Leave this off for anything confidential or health related; it is not covered by a HIPAA agreement.
              </p>
              <Switch checked={settings.allow_cloud_ai} onCheckedChange={(allow_cloud_ai) => save({ ...settings, allow_cloud_ai }, allow_cloud_ai ? 'Cloud AI allowed for dictation' : 'Dictation stays on this computer')} />
            </div>
          )}
          {cloudBlocked && <p className="mt-2 text-xs text-gray-500">Until you allow it, dictation uses the plain cleanup only.</p>}
        </div>
      </Section>

      <Section title="Tone per app" description="With AI polish on, Minuet writes in the tone that fits the app you are typing in." dim={off || !settings.ai_polish}>
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm text-ink">Everywhere else</p>
          <ChoiceSelect
            aria-label="Tone everywhere else"
            value={settings.default_style}
            onChange={(default_style) => save({ ...settings, default_style })}
            options={STYLE_OPTIONS}
          />
        </div>
        <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200">
          {settings.app_styles.map((rule, i) => (
            <li key={`${rule.app}-${i}`} className="flex items-center gap-3 px-3 py-2">
              <span className="flex-1 font-mono text-sm text-ink">{rule.app}</span>
              <ChoiceSelect
                size="sm"
                aria-label={`Tone in ${rule.app}`}
                value={rule.style}
                onChange={(style) => {
                  const app_styles = settings.app_styles.map((r, j) => (j === i ? { ...r, style } : r));
                  save({ ...settings, app_styles }, '');
                }}
                options={STYLE_OPTIONS}
              />
              <button aria-label={`Remove ${rule.app}`} onClick={() => save({ ...settings, app_styles: settings.app_styles.filter((_, j) => j !== i) }, '')} className="rounded-md p-1 text-gray-500 hover:bg-gray-100 hover:text-ink">
                <X className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const app = newApp.app.trim().toLowerCase().replace(/\.exe$/, '');
            if (!app) return;
            save({ ...settings, app_styles: [...settings.app_styles, { app, style: newApp.style }] }, `Tone set for ${app}`);
            setNewApp({ app: '', style: newApp.style });
          }}
        >
          <Input value={newApp.app} onChange={(e) => setNewApp({ ...newApp, app: e.target.value })} placeholder="App name, for example notion" />
          <ChoiceSelect aria-label="Tone for the new app" value={newApp.style} onChange={(style) => setNewApp({ ...newApp, style })} options={STYLE_OPTIONS} />
          <button type="submit" className="rounded-full border border-gray-200 px-3 hover:border-gray-300" aria-label="Add app"><Plus className="h-4 w-4" /></button>
        </form>
      </Section>

      <Section title="Dictionary" description="Names and terms to always spell your way. Add what it tends to hear instead, if you know." dim={off}>
        <Row title="Listen for these words" text="While Minuet transcribes, in dictation and in meetings, it leans toward these spellings and the names on the meeting's invite, so they come out right the first time. Works with the Parakeet speech model." checked={settings.boost_words ?? true} onChange={(boost_words) => save({ ...settings, boost_words })} />
        <Row title="Learn from my corrections" text="New spellings are added here when you fix a dictation, fix a name in your notes, or record a meeting from a calendar invite. On Windows, if you retype a word right after Minuet pastes it, Minuet offers to add it (it reads only what it pasted, for 30 seconds, never password boxes). Notes you edit also show the notes writer the style you like." checked={settings.auto_learn} onChange={(auto_learn) => save({ ...settings, auto_learn })} />
        {settings.dictionary.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {settings.dictionary.map((entry, i) => (
              <li key={`${entry.term}-${i}`} className="flex items-center gap-1 rounded-full border border-gray-200 bg-paper py-1 pl-3 pr-1 text-sm">
                <span className="font-medium text-ink">{entry.term}</span>
                {entry.sounds_like.length > 0 && <span className="text-gray-500">({entry.sounds_like.join(', ')})</span>}
                <button aria-label={`Remove ${entry.term}`} onClick={() => save({ ...settings, dictionary: settings.dictionary.filter((_, j) => j !== i) }, '')} className="rounded-full p-1 text-gray-500 hover:bg-gray-200 hover:text-ink">
                  <X className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const term = newTerm.term.trim();
            if (!term) return;
            const sounds_like = newTerm.sounds.split(',').map((s) => s.trim()).filter(Boolean);
            save({ ...settings, dictionary: [...settings.dictionary, { term, sounds_like }] }, `Added ${term}`);
            setNewTerm({ term: '', sounds: '' });
          }}
        >
          <Input className="flex-1 min-w-[140px]" value={newTerm.term} onChange={(e) => setNewTerm({ ...newTerm, term: e.target.value })} placeholder="Spell it as, for example Calla" />
          <Input className="flex-1 min-w-[140px]" value={newTerm.sounds} onChange={(e) => setNewTerm({ ...newTerm, sounds: e.target.value })} placeholder="Sounds like (optional), e.g. Kala" />
          <button type="submit" className="rounded-full bg-ink px-4 text-sm font-semibold text-white hover:bg-moss">Add</button>
        </form>
      </Section>

      <Section title="Snippets" description="Say the trigger on its own and the full text is typed instead." dim={off}>
        {settings.snippets.length > 0 && (
          <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200">
            {settings.snippets.map((snippet, i) => (
              <li key={`${snippet.trigger}-${i}`} className="flex items-start gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-ink">&ldquo;{snippet.trigger}&rdquo;</p>
                  <p className="truncate text-sm text-gray-600">{snippet.text}</p>
                </div>
                <button aria-label={`Remove ${snippet.trigger}`} onClick={() => save({ ...settings, snippets: settings.snippets.filter((_, j) => j !== i) }, '')} className="rounded-md p-1 text-gray-500 hover:bg-gray-100 hover:text-ink">
                  <Trash2 className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!newSnippet.trigger.trim() || !newSnippet.text.trim()) return;
            save({ ...settings, snippets: [...settings.snippets, { trigger: newSnippet.trigger.trim(), text: newSnippet.text }] }, 'Snippet added');
            setNewSnippet({ trigger: '', text: '' });
          }}
        >
          <Input value={newSnippet.trigger} onChange={(e) => setNewSnippet({ ...newSnippet, trigger: e.target.value })} placeholder="Trigger, for example my calendar link" />
          <textarea
            value={newSnippet.text}
            onChange={(e) => setNewSnippet({ ...newSnippet, text: e.target.value })}
            placeholder="Text to type"
            rows={3}
            className="w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm"
          />
          <button type="submit" className="rounded-full bg-ink px-4 py-2 text-sm font-semibold text-white hover:bg-moss">Add snippet</button>
        </form>
      </Section>

      <Section title="History" description="Your dictations, kept on this computer. Fix one to teach Minuet a spelling.">
        {stats && (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <label className="flex items-center gap-2">
              <Switch checked={stats.keep_history} onCheckedChange={(keep) => setPrivacy(keep, stats.retention_days)} />
              Keep history
            </label>
            <label className="flex items-center gap-2 text-gray-600">
              Delete after
              <ChoiceSelect
                size="sm"
                aria-label="Delete dictation history after"
                value={stats.retention_days}
                onChange={(days) => setPrivacy(stats.keep_history, days)}
                options={[...[1, 7, 30, 90, 365].map((d) => ({ value: d, label: d === 1 ? '1 day' : `${d} days` })), { value: 0, label: 'Never' }]}
              />
            </label>
            {history.length > 0 && (
              <button
                onClick={async () => {
                  await invoke('dictation_clear_history');
                  refreshHistory();
                  toast.success('History cleared');
                }}
                className="ml-auto text-sm text-gray-600 underline hover:text-ink"
              >
                Clear history
              </button>
            )}
          </div>
        )}
        {history.length === 0 ? (
          <p className="text-sm text-gray-600">Nothing yet.</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {history.map((entry) => (
              <li key={entry.id} className="flex items-start gap-3 py-2.5">
                <div className="min-w-0 flex-1">
                  {editing?.id === entry.id ? (
                    <textarea
                      autoFocus
                      value={editing.text}
                      onChange={(e) => setEditing({ id: entry.id, text: e.target.value })}
                      rows={Math.min(6, Math.max(2, Math.ceil(editing.text.length / 70)))}
                      className="w-full rounded-lg border border-moss bg-white px-3 py-2 text-sm"
                    />
                  ) : (
                    <p className="whitespace-pre-wrap break-words text-sm text-ink">{entry.text}</p>
                  )}
                  <p className="mt-0.5 font-mono text-xs text-gray-500">
                    {timeAgo(entry.at)}
                    {entry.app ? ` · ${entry.app.replace(/\.exe$/, '')}` : ''}
                    {entry.kind !== 'dictation' ? ` · ${entry.kind}` : entry.polished ? ' · polished' : ''}
                  </p>
                </div>
                {editing?.id === entry.id ? (
                  <>
                    <button aria-label="Save correction" onClick={saveCorrection} className="rounded-md p-1.5 text-moss hover:bg-sage"><Check className="h-4 w-4" /></button>
                    <button aria-label="Cancel" onClick={() => setEditing(null)} className="rounded-md p-1.5 text-gray-500 hover:bg-gray-100"><X className="h-4 w-4" /></button>
                  </>
                ) : (
                  <>
                    <button aria-label="Fix this dictation" onClick={() => setEditing({ id: entry.id, text: entry.text })} className="rounded-md p-1.5 text-gray-500 hover:bg-gray-100 hover:text-ink"><Pencil className="h-4 w-4" /></button>
                    <button aria-label="Copy" onClick={() => copy(entry.text)} className="rounded-md p-1.5 text-gray-500 hover:bg-gray-100 hover:text-ink"><Copy className="h-4 w-4" /></button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
    </SettingsPanel>
  );
}
