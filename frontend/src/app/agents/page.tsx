'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Bot, Check, ListChecks, Loader2, Play } from 'lucide-react';
import { toast } from 'sonner';
import { PageShell } from '@/components/workspace/PageShell';
import { Markdown } from '@/components/workspace/Markdown';
import { Switch } from '@/components/ui/switch';
import { AGENTS, isAgentOn, runMeetingAgent, runWeekly } from '@/lib/workspace/agents';
import { listMeetings } from '@/lib/workspace/ai';
import { updateWorkspace, useWorkspace } from '@/lib/workspace/store';
import type { MeetingListItem } from '@/lib/workspace/types';

function ActionList() {
  const router = useRouter();
  const [items] = useWorkspace('actionItems');
  const [showDone, setShowDone] = useState(false);
  const [mineOnly, setMineOnly] = useState(false);
  const visible = items.filter((i) => (showDone ? true : !i.done) && (!mineOnly || !i.owner || /^me$/i.test(i.owner)));
  const toggle = (id: string) => updateWorkspace('actionItems', (list) => list.map((i) => (i.id === id ? { ...i, done: !i.done } : i)));
  const openCount = items.filter((i) => !i.done).length;

  return (
    <section className="rounded-xl border border-gray-200 bg-white">
      <div className="flex flex-wrap items-center gap-3 border-b border-gray-100 px-4 py-3">
        <ListChecks className="h-4 w-4 text-gray-500" />
        <h2 className="flex-1 text-sm font-semibold text-gray-900">Action items {openCount > 0 && <span className="font-normal text-gray-500">({openCount} open)</span>}</h2>
        <label className="flex items-center gap-1.5 text-xs text-gray-600">
          <input type="checkbox" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} /> Mine
        </label>
        <label className="flex items-center gap-1.5 text-xs text-gray-600">
          <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> Show done
        </label>
      </div>
      {visible.length === 0 ? (
        <p className="px-4 py-6 text-sm text-gray-500">{items.length ? 'All caught up.' : 'Action items from your meetings collect here once the Action tracker runs.'}</p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {visible.map((item) => (
            <li key={item.id} className="flex items-start gap-3 px-4 py-2.5">
              <button
                onClick={() => toggle(item.id)}
                className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${item.done ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-300 hover:border-gray-500'}`}
                aria-label={item.done ? 'Mark not done' : 'Mark done'}
              >
                {item.done && <Check className="h-3 w-3" />}
              </button>
              <div className="min-w-0 flex-1">
                <p className={`text-sm ${item.done ? 'text-gray-400 line-through' : 'text-gray-900'}`}>{item.text}</p>
                <p className="mt-0.5 text-xs text-gray-500">
                  {item.owner && <span className="mr-2 rounded bg-gray-100 px-1.5 py-0.5">{item.owner}</span>}
                  {item.due && <span className="mr-2">Due {item.due}</span>}
                  <button onClick={() => router.push(`/meeting-details?id=${item.meetingId}`)} className="underline-offset-2 hover:underline">
                    {item.meetingTitle}
                  </button>
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function AgentsPage() {
  const [settings] = useWorkspace('agentSettings');
  const [runs] = useWorkspace('agentRuns');
  const [meetings, setMeetings] = useState<MeetingListItem[]>([]);
  const [running, setRunning] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    listMeetings().then(setMeetings).catch(() => setMeetings([]));
  }, []);
  const latest = meetings[0];
  const titleOf = useMemo(() => new Map(meetings.map((m) => [m.id, m.title])), [meetings]);

  const setAuto = (agentId: string, auto: boolean) => updateWorkspace('agentSettings', (all) => ({ ...all, [agentId]: { auto } }));

  const runNow = async (agentId: string) => {
    setRunning(agentId);
    try {
      if (agentId === 'weekly') await runWeekly();
      else if (latest) await runMeetingAgent(agentId, latest.id);
      setExpanded(agentId);
    } catch (error) {
      toast.error("The agent couldn't finish", { description: error instanceof Error ? error.message : String(error) });
    } finally {
      setRunning(null);
    }
  };

  return (
    <PageShell
      title="Agents"
      description="On-device agents that work through your meetings for you. They use the summary model you picked in Settings, so with a local model nothing leaves this computer."
    >
      <div className="space-y-6">
        <ActionList />

        <section className="grid gap-3 md:grid-cols-2">
          {AGENTS.map((agent) => {
            const on = settings[agent.id] ? settings[agent.id].auto : agent.autoByDefault;
            const agentRuns = Object.entries(runs[agent.id] ?? {}).sort((a, b) => b[1].at.localeCompare(a[1].at));
            const last = agentRuns[0];
            const canRunNow = agent.id === 'weekly' || (agent.scope === 'meeting' && !!latest);
            return (
              <div key={agent.id} className="flex flex-col rounded-xl border border-gray-200 bg-white p-4">
                <div className="flex items-start gap-3">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gray-100 text-gray-700">
                    <Bot className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-gray-900">{agent.name}</p>
                    <p className="mt-0.5 text-xs leading-5 text-gray-600">{agent.description}</p>
                  </div>
                  {agent.scope !== 'event' && <Switch checked={on} onCheckedChange={(value) => setAuto(agent.id, value)} aria-label={`Run ${agent.name} automatically`} />}
                </div>
                <div className="mt-3 flex items-center gap-2 text-xs text-gray-500">
                  {agent.scope === 'event' ? (
                    <span>Run it from Coming up, on any meeting.</span>
                  ) : (
                    <span className="flex-1">{on ? (agent.scope === 'week' ? 'Runs Fridays after 3 PM' : 'Runs after each meeting') : 'Off'}</span>
                  )}
                  {canRunNow && agent.scope !== 'event' && (
                    <button onClick={() => runNow(agent.id)} disabled={running !== null} className="inline-flex items-center gap-1 rounded-md border border-gray-200 px-2 py-1 text-gray-700 hover:border-gray-300 disabled:opacity-50">
                      {running === agent.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                      {agent.id === 'weekly' ? 'Run now' : 'Run on latest meeting'}
                    </button>
                  )}
                </div>
                {last && (
                  <div className="mt-3 border-t border-gray-100 pt-3">
                    <button onClick={() => setExpanded(expanded === agent.id ? null : agent.id)} className="text-left text-xs text-gray-500 hover:text-gray-800">
                      Last run {new Date(last[1].at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                      {agent.scope === 'meeting' && titleOf.get(last[0]) ? ` on ${titleOf.get(last[0])}` : ''}
                      {expanded === agent.id ? ' (hide)' : ' (show)'}
                    </button>
                    {expanded === agent.id && <Markdown text={last[1].output} className="mt-2" />}
                  </div>
                )}
              </div>
            );
          })}
        </section>
        <p className="text-xs text-gray-500">Agents switched on run a few minutes after a meeting's summary is ready, and never while you're recording. {isAgentOn('actions') ? '' : 'The action list fills only while the Action tracker is on.'}</p>
      </div>
    </PageShell>
  );
}
