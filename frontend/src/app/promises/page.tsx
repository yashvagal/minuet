'use client';

import React, { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CalendarClock, Check, Copy, Loader2, Mail, PenLine } from 'lucide-react';
import { toast } from 'sonner';
import { PageShell } from '@/components/workspace/PageShell';
import { openExternal } from '@/components/workspace/CalendarConnect';
import { isAgentOn } from '@/lib/workspace/agents';
import { dueLabel } from '@/lib/workspace/promiseLogic';
import { draftFollowUp, mailtoFor, promiseViews, setDone, setDueDay, type PromiseView } from '@/lib/workspace/promises';
import { useWorkspace } from '@/lib/workspace/store';

type Tab = 'mine' | 'theirs' | 'unclear' | 'done';

const TABS: { id: Tab; label: string; empty: string }[] = [
  { id: 'mine', label: 'You owe', empty: 'Nothing you promised is open. Commitments you make in meetings show up here.' },
  { id: 'theirs', label: 'Owed to you', empty: 'No one owes you anything right now. What others promise you in meetings shows up here.' },
  { id: 'unclear', label: 'No owner', empty: 'Every open commitment has an owner.' },
  { id: 'done', label: 'Done', empty: 'Promises you check off move here.' },
];

const GROUPS: { state: PromiseView['state']; label: string }[] = [
  { state: 'overdue', label: 'Overdue' },
  { state: 'today', label: 'Due today' },
  { state: 'soon', label: 'Next few days' },
  { state: 'later', label: 'Later' },
  { state: 'none', label: 'No date said' },
];

function PromiseRow({ view, now }: { view: PromiseView; now: Date }) {
  const router = useRouter();
  const [editingDate, setEditingDate] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [showDraft, setShowDraft] = useState(false);
  const late = view.state === 'overdue';
  const canDraft = !view.done && view.direction !== 'unclear' && (view.direction === 'theirs' || late);
  const mailto = mailtoFor(view);

  const draft = async () => {
    setDrafting(true);
    try {
      await draftFollowUp(view.id);
      setShowDraft(true);
    } catch (error) {
      toast.error("Couldn't write the draft", { description: error instanceof Error ? error.message : String(error) });
    } finally {
      setDrafting(false);
    }
  };

  const copyDraft = async () => {
    if (!view.draft) return;
    const text = view.draft.subject ? `Subject: ${view.draft.subject}\n\n${view.draft.body}` : view.draft.body;
    await navigator.clipboard.writeText(text);
    toast.success('Draft copied');
  };

  return (
    <li className="px-4 py-3">
      <div className="flex items-start gap-3">
        <button
          type="button"
          onClick={() => setDone(view.id, !view.done)}
          className={`mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-md border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss ${
            view.done ? 'border-moss bg-moss text-white' : 'border-gray-300 bg-white hover:border-moss'
          }`}
          aria-label={view.done ? `Mark "${view.text}" not done` : `Mark "${view.text}" done`}
        >
          {view.done && <Check className="h-3 w-3" aria-hidden="true" />}
        </button>
        <div className="min-w-0 flex-1">
          <p className={`text-[15px] leading-6 ${view.done ? 'text-gray-400 line-through' : 'text-ink'}`}>{view.text}</p>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-600">
            {view.direction === 'theirs' && view.owner && <span className="rounded-full bg-sage px-2 py-0.5 font-medium text-ink">{view.owner}</span>}
            {editingDate ? (
              <input
                type="date"
                autoFocus
                defaultValue={view.dueDay ?? ''}
                onBlur={() => setEditingDate(false)}
                onChange={async (e) => {
                  await setDueDay(view.id, e.target.value || null);
                  setEditingDate(false);
                }}
                className="rounded border border-gray-300 px-1.5 py-0.5 text-xs text-ink"
                aria-label="Due date"
              />
            ) : (
              <button
                type="button"
                onClick={() => setEditingDate(true)}
                className={`inline-flex items-center gap-1 rounded hover:text-ink ${late && !view.done ? 'font-semibold text-[#9A4A1F]' : ''}`}
                title="Change the due date"
              >
                <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                {view.dueDay ? `Due ${dueLabel(view.dueDay, now)}` : view.due ? `"${view.due}"` : 'Add a date'}
              </button>
            )}
            <button type="button" onClick={() => router.push(`/meeting-details?id=${view.meetingId}`)} className="truncate underline-offset-2 hover:text-ink hover:underline">
              {view.meetingTitle}
            </button>
          </div>
          {canDraft && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {view.draft ? (
                <button type="button" onClick={() => setShowDraft(!showDraft)} className="inline-flex h-8 items-center gap-1.5 rounded-full border border-gray-200 px-3 text-xs font-medium text-ink hover:bg-sage">
                  <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                  {showDraft ? 'Hide draft' : view.draft.kind === 'nudge' ? 'Follow-up draft ready' : 'Update draft ready'}
                </button>
              ) : (
                <button type="button" onClick={draft} disabled={drafting} className="inline-flex h-8 items-center gap-1.5 rounded-full border border-gray-200 px-3 text-xs font-medium text-ink hover:bg-sage disabled:opacity-60">
                  {drafting ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <PenLine className="h-3.5 w-3.5" aria-hidden="true" />}
                  {drafting ? 'Writing...' : view.direction === 'theirs' ? 'Draft a follow-up' : 'Draft an update'}
                </button>
              )}
            </div>
          )}
          {showDraft && view.draft && (
            <div className="mt-3 rounded-xl border border-gray-200 bg-paper p-4">
              {view.draft.subject && <p className="text-sm font-semibold text-ink">{view.draft.subject}</p>}
              <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-gray-800">{view.draft.body}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {mailto && (
                  <button type="button" onClick={() => openExternal(mailto)} className="inline-flex h-8 items-center gap-1.5 rounded-full bg-ink px-3 text-xs font-semibold text-paper hover:bg-[#2B3A2F]">
                    <Mail className="h-3.5 w-3.5" aria-hidden="true" /> Open in email
                  </button>
                )}
                <button type="button" onClick={copyDraft} className="inline-flex h-8 items-center gap-1.5 rounded-full border border-gray-200 px-3 text-xs font-medium text-ink hover:bg-sage">
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" /> Copy
                </button>
                <button type="button" onClick={draft} disabled={drafting} className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-gray-600 hover:text-ink disabled:opacity-60">
                  {drafting && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />} Write it again
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

export default function PromisesPage() {
  const [items] = useWorkspace('actionItems');
  const [tab, setTab] = useState<Tab>('mine');
  const now = new Date();
  const views = useMemo(() => promiseViews(items, new Date()), [items]);
  const byTab: Record<Tab, PromiseView[]> = {
    mine: views.filter((v) => !v.done && v.direction === 'mine'),
    theirs: views.filter((v) => !v.done && v.direction === 'theirs'),
    unclear: views.filter((v) => !v.done && v.direction === 'unclear'),
    done: views.filter((v) => v.done).sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? '')).slice(0, 100),
  };
  const current = byTab[tab];
  const overdueMine = byTab.mine.filter((v) => v.state === 'overdue').length;

  return (
    <PageShell
      title="Promises"
      description="What you and the people you meet with said you'd do. Minuet reminds you at 9 AM on the day yours are due, shows what's open on the card before you meet someone, and drafts a follow-up when something slips."
    >
      {!isAgentOn('actions') && (
        <p className="mb-4 rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm text-gray-700">
          Promise keeper is off, so new meetings aren't added. Turn it on in Agents.
        </p>
      )}
      <div role="tablist" aria-label="Promises" className="mb-4 flex flex-wrap gap-2">
        {TABS.map((t) => {
          const count = byTab[t.id].length;
          const selected = tab === t.id;
          if (t.id === 'unclear' && !count && !selected) return null;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setTab(t.id)}
              className={`inline-flex h-9 items-center gap-2 rounded-full px-4 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss ${
                selected ? 'bg-ink text-paper' : 'border border-gray-200 bg-white text-gray-700 hover:bg-sage'
              }`}
            >
              {t.label}
              {t.id !== 'done' && count > 0 && <span className={`tabular-nums ${selected ? 'text-paper/80' : 'text-gray-500'}`}>{count}</span>}
              {t.id === 'mine' && overdueMine > 0 && <span className="h-1.5 w-1.5 rounded-full bg-honey" aria-label={`${overdueMine} overdue`} />}
            </button>
          );
        })}
      </div>

      {current.length === 0 ? (
        <p className="rounded-xl border border-gray-200 bg-white px-5 py-8 text-sm text-gray-600">{TABS.find((t) => t.id === tab)?.empty}</p>
      ) : tab === 'done' ? (
        <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
          {current.map((v) => (
            <PromiseRow key={v.id} view={v} now={now} />
          ))}
        </ul>
      ) : (
        <div className="space-y-5">
          {GROUPS.map((group) => {
            const list = current.filter((v) => v.state === group.state);
            if (!list.length) return null;
            return (
              <section key={group.state}>
                <h2 className="mb-2 font-mono text-[11px] font-medium uppercase tracking-[0.06em] text-gray-500">
                  {group.label} <span className="tabular-nums">{list.length}</span>
                </h2>
                <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
                  {list.map((v) => (
                    <PromiseRow key={v.id} view={v} now={now} />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </PageShell>
  );
}
