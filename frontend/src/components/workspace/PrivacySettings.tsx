'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { BaseDirectory, writeTextFile } from '@tauri-apps/plugin-fs';
import { AlertTriangle, Download, Lock, ShieldCheck } from 'lucide-react';
import { verifyUser } from '@/components/workspace/AppLock';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/switch';
import { SettingsPanel } from '@/components/settings/SettingsUI';
import { audit, getModelLocation, type ModelLocation } from '@/lib/workspace/privacy';
import { useWorkspace } from '@/lib/workspace/store';
import { exportAllMeetings } from '@/lib/workspace/sharing';
import { keyStoreName, lockMethods, lockName } from '@/lib/platform';
import { ChoiceSelect } from '@/components/ui/choice-select';

type AuditEntry = { at: string; event: string; detail: string; hash: string };
type AuditView = { entries: AuditEntry[]; total: number; intact: boolean; restored: number; note: string | null };
type SecurityStatus = { database_encrypted: boolean; files_encrypted: boolean; key_store: string };

const EVENT_LABELS: Record<string, string> = {
  notes_sent_to_cloud: 'Notes sent to a cloud model',
  dictation_sent_to_cloud: 'Dictation sent to a cloud model',
  note_exported: 'Note exported',
  all_notes_exported: 'All notes exported',
  shared_to_slack: 'Shared to Slack',
  webhook_sent: 'Webhook sent',
  webhook_failed: 'Webhook failed',
  transcripts_auto_deleted: 'Transcripts auto-deleted',
  dictation_history_cleared: 'Dictation history cleared',
  setting_changed: 'Setting changed',
  activity_log_exported: 'Activity log exported',
  activity_log_restored: 'Activity log repaired',
  meeting_deleted: 'Meeting deleted',
  meeting_restored: 'Meeting restored',
  meeting_erased: 'Meeting erased for good',
};

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4 rounded-xl border border-gray-200 bg-white p-5">
      <h3 className="text-[15px] font-semibold leading-6 text-ink">{title}</h3>
      {children}
    </section>
  );
}

export function PrivacySettings() {
  const [privacy, setPrivacy] = useWorkspace('privacy');
  const [location, setLocation] = useState<ModelLocation | null>(null);
  const [log, setLog] = useState<AuditView | null>(null);
  const [security, setSecurity] = useState<SecurityStatus | null>(null);

  const loadLog = useCallback(async () => {
    try {
      setLog(await invoke<AuditView>('audit_list', { limit: 100 }));
    } catch (e) {
      console.error(e);
    }
  }, []);

  useEffect(() => {
    getModelLocation(true).then((l) => setLocation(l?.provider ? l : null)).catch(() => setLocation(null));
    loadLog();
    invoke<SecurityStatus>('security_status').then(setSecurity).catch(() => setSecurity(null));
  }, [loadLog]);

  const change = async (next: typeof privacy, what: string) => {
    await setPrivacy(next);
    await audit('setting_changed', what);
    loadLog();
  };

  return (
    <SettingsPanel
      title="Privacy and security"
      description="Recordings, transcripts, notes and dictation are stored on this computer. Minuet sends no analytics. Data leaves only when you turn on a cloud model, Sync, Slack or a webhook, and each send is written to the activity log below."
    >

      <Card title="On this computer">
        <ul className="space-y-2 text-sm">
          {[
            { ok: security?.database_encrypted, yes: 'Meetings, transcripts and summaries are encrypted (AES-256).', no: 'The meeting database is not encrypted yet.' },
            { ok: security?.files_encrypted, yes: 'Notes, chats, dictation history, settings and the activity log are encrypted.', no: 'Some app files are not encrypted yet.' },
          ].map((row) => (
            <li key={row.yes} className="flex items-start gap-2">
              {row.ok ? <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-moss" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#B7791F]" />}
              <span className="text-gray-700">{security ? (row.ok ? row.yes : row.no) : 'Checking...'}</span>
            </li>
          ))}
        </ul>
        {security && (
          <p className="text-xs text-gray-500">
            The key is kept in {security.key_store}, tied to your sign-in on this computer. Saved audio files you choose to keep are not encrypted.
          </p>
        )}
        <div className="flex items-start justify-between gap-4 border-t border-gray-100 pt-4">
          <div>
            <p className="flex items-center gap-2 text-sm font-medium text-ink"><Lock className="h-4 w-4 text-moss" /> Lock Minuet with {lockName()}</p>
            <p className="text-sm text-gray-600">Asks for {lockMethods()} when Minuet opens and after it sits unused.</p>
          </div>
          <Switch
            checked={Boolean(privacy.appLock)}
            onCheckedChange={async (v) => {
              if (v) {
                const result = await verifyUser();
                if (!result.unlocked) {
                  toast.error(result.message ?? `${lockName()} did not confirm it was you.`);
                  return;
                }
              }
              await change({ ...privacy, appLock: v }, `app lock ${v ? 'on' : 'off'}`);
            }}
          />
        </div>
        {privacy.appLock && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-gray-600">Lock again after</p>
            <ChoiceSelect
              aria-label="Lock again after"
              value={privacy.lockAfterMinutes ?? 15}
              onChange={(minutes) => {
                change({ ...privacy, lockAfterMinutes: minutes }, minutes ? `app locks after ${minutes} idle minutes` : 'app locks only at launch');
              }}
              options={[...[5, 15, 30, 60].map((m) => ({ value: m, label: `${m} minutes idle` })), { value: 0, label: 'Only when Minuet opens' }]}
            />
          </div>
        )}
      </Card>

      <Card title="AI models">
        <div className="flex items-start gap-3 rounded-lg bg-paper p-3 text-sm">
          {location?.local || location?.provider === 'minuet-cloud' ? <ShieldCheck className="mt-0.5 h-4 w-4 text-moss" /> : <AlertTriangle className="mt-0.5 h-4 w-4 text-[#B7791F]" />}
          <p className="text-gray-700">
            {location?.provider
              ? location.local
                ? `Your summary model (${location.model}) runs on this computer. Notes never leave it for AI.`
                : location.provider === 'minuet-cloud'
                  ? privacy.cloudflareForAgents !== false || privacy.allowCloudAI
                    ? 'Meeting notes, Ask, recipes and agents run on your own Cloudflare account (free, nothing kept). Nothing large runs on this computer.'
                    : 'Meeting notes are written on your own Cloudflare account (free, nothing kept). Ask, recipes and agents run on this computer.'
                  : `Your summary model is ${location.provider} (${location.model}), a cloud service. Meeting summaries you generate go there.`
              : 'No summary model picked yet.'}
          </p>
        </div>
        {location?.provider === 'minuet-cloud' && (
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-ink">Run Ask, recipes and agents on your Cloudflare account</p>
              <p className="text-sm text-gray-600">
                On by default: the same account your notes go to, so the large local model (1.5-3 GB of memory) isn&apos;t
                loaded after meetings. Turn off to keep them on this computer.
              </p>
            </div>
            <Switch
              checked={privacy.cloudflareForAgents !== false}
              onCheckedChange={(v) => change({ ...privacy, cloudflareForAgents: v }, `agents ${v ? 'run on Cloudflare' : 'run on this computer'}`)}
              aria-label="Run Ask, recipes and agents on your Cloudflare account"
            />
          </div>
        )}
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-ink">Allow Ask, recipes and agents to use a cloud model</p>
            <p className="text-sm text-gray-600">
              Off by default. Cloud providers are not covered by a HIPAA business associate agreement through Minuet, so keep this
              off for patient, client-confidential or regulated work and use a local model instead.
            </p>
          </div>
          <Switch checked={privacy.allowCloudAI} onCheckedChange={(v) => change({ ...privacy, allowCloudAI: v }, `cloud AI for notes ${v ? 'allowed' : 'turned off'}`)} />
        </div>
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-ink">Redact personal numbers before anything goes to the cloud</p>
            <p className="text-sm text-gray-600">Replaces emails, phone, card, ID and long account numbers with labels like [phone].</p>
          </div>
          <Switch checked={privacy.redactForCloud} onCheckedChange={(v) => change({ ...privacy, redactForCloud: v }, `cloud redaction ${v ? 'on' : 'off'}`)} />
        </div>
      </Card>

      <Card title="Keeping data">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-ink">Delete transcripts after</p>
            <p className="text-sm text-gray-600">Your notes, summaries and action items stay. Only the word-for-word transcript is removed.</p>
          </div>
          <ChoiceSelect
            aria-label="Delete transcripts after"
            value={privacy.transcriptRetentionDays}
            onChange={(days) => {
              change({ ...privacy, transcriptRetentionDays: days, lastPurgeAt: null }, days ? `transcripts deleted after ${days} days` : 'transcripts kept');
            }}
            options={[{ value: 0, label: 'Keep them' }, ...[7, 30, 90, 180, 365].map((d) => ({ value: d, label: `${d} days` }))]}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 pt-4">
          <div>
            <p className="text-sm font-medium text-ink">Export everything</p>
            <p className="text-sm text-gray-600">All meetings with notes, summaries and action items, as one CSV in Downloads.</p>
          </div>
          <button
            onClick={async () => {
              try {
                const { name, count } = await exportAllMeetings();
                toast.success(`Saved ${count} meetings to Downloads/${name}`);
                loadLog();
              } catch (e) {
                toast.error(String(e));
              }
            }}
            className="inline-flex items-center gap-2 rounded-full border border-gray-200 px-4 py-2 text-sm hover:border-gray-300"
          >
            <Download className="h-4 w-4" /> Export CSV
          </button>
        </div>
        <p className="text-xs text-gray-500">
          Dictation history has its own retention under Settings &gt; Dictation. Saving audio recordings is off unless you turn it on under Recordings.
        </p>
      </Card>

      <Card title="Activity log">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-gray-600">
            An append-only record of exports, deletions, setting changes and anything sent off this computer. It is kept in three
            places: the encrypted log file, a copy in the encrypted database that can only be added to, and a marker in{' '}
            {keyStoreName()}. If anything is changed or removed outside Minuet, it is caught here and the log is rebuilt.
          </p>
          <button
            onClick={async () => {
              try {
                const text = await invoke<string>('audit_export_csv');
                const name = `Minuet activity log ${new Date().toISOString().slice(0, 10)}.csv`;
                await writeTextFile(name, text, { baseDir: BaseDirectory.Download });
                toast.success(`Saved to Downloads/${name}`);
                loadLog();
              } catch (e) {
                toast.error(String(e));
              }
            }}
            className="inline-flex items-center gap-2 rounded-full border border-gray-200 px-4 py-2 text-sm hover:border-gray-300"
          >
            <Download className="h-4 w-4" /> Export log
          </button>
        </div>
        {log && (
          <div className="space-y-1">
            <p className={`flex items-center gap-2 text-sm ${log.intact ? 'text-moss' : 'text-red-700'}`}>
              {log.intact ? <ShieldCheck className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
              {log.intact ? `${log.total} entries, all three copies agree` : 'Some entries were removed outside Minuet and could not be recovered'}
            </p>
            {log.note && (
              <p className={`text-sm ${log.intact ? 'text-[#8A5A12]' : 'text-red-700'}`}>
                {log.note}
                {log.restored > 0 && ` ${log.restored} ${log.restored === 1 ? 'entry was' : 'entries were'} put back.`}
              </p>
            )}
          </div>
        )}
        {log && log.entries.length > 0 ? (
          <ul className="max-h-80 divide-y divide-gray-100 overflow-y-auto rounded-lg border border-gray-200">
            {log.entries.map((entry) => (
              <li key={entry.hash} className="flex gap-3 px-3 py-2 text-sm">
                <time className="w-36 shrink-0 font-mono text-xs leading-5 text-gray-500">{new Date(entry.at).toLocaleString()}</time>
                <div className="min-w-0">
                  <p className="font-medium text-ink">{EVENT_LABELS[entry.event] ?? entry.event.replace(/_/g, ' ')}</p>
                  {entry.detail && <p className="break-words text-gray-600">{entry.detail}</p>}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-gray-600">Nothing recorded yet.</p>
        )}
      </Card>
    </SettingsPanel>
  );
}
