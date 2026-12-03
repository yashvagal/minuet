'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Handshake, Loader2, Play } from 'lucide-react';
import { toast } from 'sonner';
import { PageShell } from '@/components/workspace/PageShell';
import { Markdown } from '@/components/workspace/Markdown';
import { Switch } from '@/components/ui/switch';
import { AGENTS, isAgentOn, runDaily, runMeetingAgent, runWeekly } from '@/lib/workspace/agents';
import { listMeetings } from '@/lib/workspace/ai';
import { updateWorkspace, useWorkspace } from '@/lib/workspace/store';
import type { MeetingListItem } from '@/lib/workspace/types';

/** The commitments the Promise keeper collects live on their own page now. */
function PromisesLink() {
  const router = useRouter();
  const [items] = useWorkspace('actionItems');
  const open = items.filter((i) => !i.done).length;
  return (
    <button
      type="button"
      onClick={() => router.push('/promises')}
      className="flex w-full items-center gap-3 rounded-xl border border-gray-200 bg-white px-4 py-3 text-left hover:bg-sage focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss"
    >
      <Handshake className="h-4 w-4 text-moss" aria-hidden="true" />
      <span className="flex-1 text-sm font-semibold text-ink">Promises {open > 0 && <span className="font-normal text-gray-600">({open} open)</span>}</span>
      <span className="text-sm text-gray-600">Open</span>
    </button>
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
      else if (agentId === 'daily') await runDaily();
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
        <PromisesLink />

        <section className="divide-y divide-gray-200 overflow-hidden rounded-xl border border-gray-200 bg-white">
          {AGENTS.map((agent) => {
            const on = settings[agent.id] ? settings[agent.id].auto : agent.autoByDefault;
            const agentRuns = Object.entries(runs[agent.id] ?? {}).sort((a, b) => b[1].at.localeCompare(a[1].at));
            const last = agentRuns[0];
            const canRunNow = agent.id === 'weekly' || agent.id === 'daily' || (agent.scope === 'meeting' && !!latest);
            return (
              <div key={agent.id} className="flex flex-col px-5 py-4">
                <div className="flex items-start gap-4">
                  <div className="min-w-0 flex-1">
                    <p className="text-[15px] font-semibold text-ink">{agent.name}</p>
                    <p className="mt-0.5 text-sm leading-6 text-gray-600">{agent.description}</p>
                  </div>
                  {agent.scope !== 'event' && <Switch checked={on} onCheckedChange={(value) => setAuto(agent.id, value)} aria-label={`Run ${agent.name} automatically`} />}
                </div>
                <div className="mt-2 flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.06em] text-gray-500">
                  {agent.scope === 'event' ? (
                    <span>Run it from Coming up, on any meeting.</span>
                  ) : (
                    <span className="flex-1">{on ? (agent.scope === 'week' ? 'Runs Fridays after 3 PM' : agent.scope === 'day' ? 'Runs each morning from 7 AM' : 'Runs after each meeting') : 'Off'}</span>
                  )}
                  {canRunNow && agent.scope !== 'event' && (
                    <button onClick={() => runNow(agent.id)} disabled={running !== null} className="inline-flex items-center gap-1 rounded-full border border-gray-200 px-3 py-1 font-sans text-xs normal-case tracking-normal text-gray-700 hover:border-gray-300 disabled:opacity-50">
                      {running === agent.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                      {agent.id === 'weekly' || agent.id === 'daily' ? 'Run now' : 'Run on latest meeting'}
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
        <p className="text-xs text-gray-500">Agents switched on run a few minutes after a meeting's summary is ready, and never while you're recording. {isAgentOn('actions') ? '' : 'Promises only fill while the Promise keeper is on.'}</p>
      </div>
    </PageShell>
  );
}
