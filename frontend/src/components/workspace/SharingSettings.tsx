'use client';

import React, { useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import { audit } from '@/lib/workspace/privacy';
import { isSlackWebhook } from '@/lib/workspace/sharing';
import { useWorkspace } from '@/lib/workspace/store';

/** Slack and webhooks: where notes can go when you share them. */
export function SharingSettings() {
  const [sharing, setSharing] = useWorkspace('sharing');
  const [slack, setSlack] = useState(sharing.slackWebhook);
  const [hook, setHook] = useState('');

  useEffect(() => setSlack(sharing.slackWebhook), [sharing.slackWebhook]);

  return (
    <>
      <section className="space-y-4 rounded-xl border border-gray-200 bg-white p-5">
        <div>
        <h3 className="text-[15px] font-semibold leading-6 text-ink">Slack</h3>
        <p className="mt-0.5 text-sm leading-6 text-gray-600">
          Paste an incoming webhook for the channel notes should go to (Slack: Apps, Incoming Webhooks, Add to Slack). Then use
          Share to Slack on any meeting or Ask answer. Nothing posts on its own.
        </p>
        </div>
        <form
          className="flex gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            const url = slack.trim();
            if (url && !isSlackWebhook(url)) {
              toast.error('That is not a Slack webhook. It starts with https://hooks.slack.com/services/');
              return;
            }
            await setSharing({ ...sharing, slackWebhook: url });
            await audit('setting_changed', url ? 'Slack webhook added' : 'Slack webhook removed');
            toast.success(url ? 'Slack connected' : 'Slack removed');
          }}
        >
          <Input type="password" autoComplete="off" value={slack} onChange={(e) => setSlack(e.target.value)} placeholder="https://hooks.slack.com/services/..." />
          <button type="submit" className="inline-flex h-9 shrink-0 items-center rounded-full bg-ink px-4 text-sm font-semibold text-paper hover:bg-moss focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss">Save</button>
        </form>
      </section>

      <section className="space-y-4 rounded-xl border border-gray-200 bg-white p-5">
        <div>
        <h3 className="text-[15px] font-semibold leading-6 text-ink">Webhooks</h3>
        <p className="mt-0.5 text-sm leading-6 text-gray-600">
          When a meeting&apos;s notes are ready, Minuet posts the title, summary and action items as JSON to these addresses (for
          Zapier, Make, n8n or your own CRM). https only. Only add services you trust with your notes.
        </p>
        </div>
        {sharing.webhooks.length > 0 && (
          <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200">
            {sharing.webhooks.map((url, i) => (
              <li key={url} className="flex items-center gap-3 px-3 py-2">
                <span className="flex-1 truncate font-mono text-sm text-ink">{url}</span>
                <button
                  aria-label="Remove webhook"
                  onClick={async () => {
                    await setSharing({ ...sharing, webhooks: sharing.webhooks.filter((_, j) => j !== i) });
                    await audit('setting_changed', `webhook removed (${new URL(url).host})`);
                  }}
                  className="rounded-md p-1 text-gray-500 hover:bg-gray-100 hover:text-ink"
                >
                  <X className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="flex gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            const url = hook.trim();
            try {
              if (new URL(url).protocol !== 'https:') throw new Error();
            } catch {
              toast.error('Use a full https:// address.');
              return;
            }
            await setSharing({ ...sharing, webhooks: [...sharing.webhooks, url].slice(0, 10) });
            await audit('setting_changed', `webhook added (${new URL(url).host})`);
            setHook('');
          }}
        >
          <Input value={hook} onChange={(e) => setHook(e.target.value)} placeholder="https://hooks.zapier.com/..." />
          <button type="submit" aria-label="Add webhook" className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-gray-300 bg-white text-ink hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss"><Plus className="h-4 w-4" /></button>
        </form>
      </section>
    </>
  );
}
