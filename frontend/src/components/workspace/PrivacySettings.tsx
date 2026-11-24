'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { BaseDirectory, writeTextFile } from '@tauri-apps/plugin-fs';
import { AlertTriangle, Download, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/switch';
import { audit, getModelLocation, type ModelLocation } from '@/lib/workspace/privacy';
import { useWorkspace } from '@/lib/workspace/store';
import { exportAllMeetings } from '@/lib/workspace/sharing';

type AuditEntry = { at: string; event: string; detail: string; hash: string };
type AuditView = { entries: AuditEntry[]; total: number; intact: boolean };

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
  meeting_deleted: 'Meeting deleted',
};

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4 rounded-xl border border-gray-200 bg-white p-5">
      <h4 className="font-display text-lg font-bold tracking-[-0.02em] text-ink">{title}</h4>
      {children}
    </section>
  );
}

export function PrivacySettings() {
  const [privacy, setPrivacy] = useWorkspace('privacy');
  const [location, setLocation] = useState<ModelLocation | null>(null);
  const [log, setLog] = useState<AuditView | null>(null);

  const loadLog = useCallback(async () => {
    try {
      setLog(await invoke<AuditView>('audit_list', { limit: 100 }));
    } catch (e) {
      console.error(e);
    }
  }, []);

  useEffect(() => {
    getModelLocation(true).then(setLocation).catch(() => setLocation(null));
    loadLog();
  }, [loadLog]);

  const change = async (next: typeof privacy, what: string) => {
    await setPrivacy(next);
    await audit('setting_changed', what);
    loadLog();
  };

  return (
    <div className="max-w-3xl space-y-5 py-6">
      <div>
        <h3 className="font-display text-2xl font-bold tracking-[-0.02em] text-ink">Privacy and security</h3>
        <p className="mt-1 text-sm text-gray-600">
          Recordings, transcripts, notes and dictation are stored on this computer. Minuet sends no analytics. Data leaves only
          when you turn on a cloud model, Sync, Slack or a webhook, and each send is written to the activity log below.
        </p>
      </div>

      <Card title="AI models">
        <div className="flex items-start gap-3 rounded-lg bg-paper p-3 text-sm">
          {location?.local ? <ShieldCheck className="mt-0.5 h-4 w-4 text-moss" /> : <AlertTriangle className="mt-0.5 h-4 w-4 text-[#B7791F]" />}
          <p className="text-gray-700">
            {location
              ? location.local
                ? `Your summary model (${location.model}) runs on this computer. Notes never leave it for AI.`
                : `Your summary model is ${location.provider} (${location.model}), a cloud service. Meeting summaries you generate go there.`
              : 'No summary model picked yet.'}
          </p>
        </div>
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
          <select
            value={privacy.transcriptRetentionDays}
            onChange={(e) => {
              const days = Number(e.target.value);
              change({ ...privacy, transcriptRetentionDays: days, lastPurgeAt: null }, days ? `transcripts deleted after ${days} days` : 'transcripts kept');
            }}
            className="h-9 rounded-lg border border-gray-200 bg-white px-2 text-sm"
          >
            <option value={0}>Keep them</option>
            {[7, 30, 90, 180, 365].map((d) => <option key={d} value={d}>{d} days</option>)}
          </select>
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
            An append-only record of exports, deletions, setting changes and anything sent off this computer. Entries are chained by
            hash, so an edit made outside Minuet shows up here.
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
          <p className={`flex items-center gap-2 text-sm ${log.intact ? 'text-moss' : 'text-red-700'}`}>
            {log.intact ? <ShieldCheck className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
            {log.intact ? `${log.total} entries, chain intact` : 'The log was changed outside Minuet'}
          </p>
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
    </div>
  );
}
