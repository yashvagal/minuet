'use client';

import React, { useEffect, useState } from 'react';
import { ASK_MEETING_EVENT } from '@/lib/workspace/notesEdit';
import { invoke } from '@tauri-apps/api/core';
import { SnapshotStrip } from './SnapshotStrip';
import { Bot, CalendarCheck, Copy, Download, Folder as FolderIcon, Loader2, Mail, MessageSquare, NotebookPen, Send, Share2, Sparkles, Users } from 'lucide-react';
import { toast } from 'sonner';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { AGENTS, runMeetingAgent } from '@/lib/workspace/agents';
import { loadMeeting } from '@/lib/workspace/ai';
import { readWorkspace, updateWorkspace, useWorkspace } from '@/lib/workspace/store';
import { Textarea } from '@/components/ui/textarea';
import { AskPanel } from './AskPanel';
import { openExternal } from './CalendarConnect';
import { Markdown } from './Markdown';
import { exportMeeting, sendToSlack } from '@/lib/workspace/sharing';
import { sendNotesToCalla } from '@/lib/workspace/calendar/sources';
import { audit } from '@/lib/workspace/privacy';

type Tab = 'notes' | 'ask' | 'follow-up' | 'agents' | 'details';

function splitSubject(text: string): { subject: string; body: string } {
  const match = text.match(/^\s*Subject:\s*(.+)\n+/i);
  return match ? { subject: match[1].trim(), body: text.slice(match[0].length).trim() } : { subject: '', body: text.trim() };
}

async function meetingMarkdown(meetingId: string): Promise<string> {
  const meeting = await loadMeeting(meetingId);
  if (!meeting) return '';
  const parts = [`# ${meeting.title}`, new Date(meeting.started_at).toLocaleString()];
  const enhanced = readWorkspace('agentRuns').enhance?.[meetingId]?.output;
  const mine = readWorkspace('myNotes')[meetingId] || meeting.notes_markdown;
  if (enhanced && mine) parts.push(enhanced);
  else if (meeting.summary_markdown) parts.push(meeting.summary_markdown);
  if (mine && !enhanced) parts.push(`## My notes\n${mine}`);
  return parts.join('\n\n');
}

export function MeetingAssistant({ meetingId }: { meetingId: string }) {
  const [open, setOpen] = useState(false);
  const [myNotes] = useWorkspace('myNotes');
  const [snapshots] = useWorkspace('snapshots');
  const shots = snapshots[meetingId] ?? [];
  const [tab, setTab] = useState<Tab>(() => (readWorkspace('myNotes')[meetingId] || readWorkspace('snapshots')[meetingId]?.length ? 'notes' : 'ask'));
  const [runs] = useWorkspace('agentRuns');
  const [links] = useWorkspace('meetingLinks');
  const [folders] = useWorkspace('folders');
  const [sharing] = useWorkspace('sharing');
  const [busy, setBusy] = useState<string | null>(null);
  const link = links[meetingId];
  const followUp = runs['follow-up']?.[meetingId]?.output;
  const others = link?.attendees.filter((a) => !a.self) ?? [];
  const [pendingAsk, setPendingAsk] = useState<{ text: string; nonce: number } | null>(null);

  // The Ask bar under the notes opens this panel on Ask with the question already sent.
  useEffect(() => {
    const onAsk = (event: Event) => {
      const detail = (event as CustomEvent<{ meetingId: string; question: string }>).detail;
      if (!detail || detail.meetingId !== meetingId) return;
      setTab('ask');
      setOpen(true);
      setPendingAsk({ text: detail.question, nonce: Date.now() });
    };
    window.addEventListener(ASK_MEETING_EVENT, onAsk);
    return () => window.removeEventListener(ASK_MEETING_EVENT, onAsk);
  }, [meetingId]);

  const run = async (agentId: string) => {
    setBusy(agentId);
    try {
      await runMeetingAgent(agentId, meetingId);
    } catch (error) {
      toast.error("Couldn't run that", { description: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  const callaBooking = link?.calla;
  const sendToCalla = async () => {
    const connection = readWorkspace('calendar').calla;
    if (!callaBooking || !connection) return;
    setBusy('calla');
    try {
      const summary = await meetingMarkdown(meetingId);
      if (!summary.trim()) throw new Error('There are no notes for this meeting yet.');
      await sendNotesToCalla(connection, callaBooking.bookingUid, summary);
      await audit('notes_sent_to_calla', `${link?.title ?? meetingId} (booking ${callaBooking.bookingUid})`);
      toast.success('Notes added to the booking in Calla');
    } catch (error) {
      toast.error("Couldn't send to Calla", { description: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  const emailFollowUp = () => {
    if (!followUp) return;
    const { subject, body } = splitSubject(followUp);
    const to = others.map((a) => a.email).join(',');
    void openExternal(`mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject || link?.title || 'Follow-up')}&body=${encodeURIComponent(body)}`);
  };

  const toggleFolder = (folderId: string) =>
    updateWorkspace('folders', (list) =>
      list.map((f) =>
        f.id === folderId ? { ...f, meetingIds: f.meetingIds.includes(meetingId) ? f.meetingIds.filter((id) => id !== meetingId) : [...f.meetingIds, meetingId] } : f
      )
    );

  const tabs: { id: Tab; label: string; icon: typeof Bot }[] = [
    { id: 'notes', label: 'My notes', icon: NotebookPen },
    { id: 'ask', label: 'Ask', icon: MessageSquare },
    { id: 'follow-up', label: 'Follow-up', icon: Mail },
    { id: 'agents', label: 'Agents', icon: Bot },
    { id: 'details', label: 'Details', icon: Users },
  ];

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        aria-label="Ask Minuet"
        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-gray-300 bg-white px-3 text-sm font-medium text-ink hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss dark:bg-paper"
      >
        <Sparkles className="h-4 w-4 text-moss" aria-hidden="true" />
        <span className="hidden @[34rem]:inline">Ask Minuet</span>
        <span className="@[34rem]:hidden">Ask</span>
      </button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-lg">
          <SheetTitle className="border-b border-gray-100 px-5 py-4 text-base">{link?.title ?? 'This meeting'}</SheetTitle>
          <div className="flex gap-1 border-b border-gray-100 px-3 py-2">
            {tabs.map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  onClick={() => setTab(t.id)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium ${tab === t.id ? 'bg-gray-900 text-white' : 'text-gray-600 hover:bg-gray-100'}`}
                >
                  <Icon className="h-3.5 w-3.5" /> {t.label}
                </button>
              );
            })}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            {tab === 'notes' && (
              <div className="space-y-4">
                <Textarea
                  value={myNotes[meetingId] ?? ''}
                  onChange={(e) => updateWorkspace('myNotes', (all) => ({ ...all, [meetingId]: e.target.value }))}
                  rows={6}
                  placeholder="Your own notes for this meeting. Jot shorthand, then Enhance fills in the details from the transcript."
                  aria-label="My notes"
                />
                <button
                  onClick={() => run('enhance')}
                  disabled={busy !== null || !(myNotes[meetingId] ?? '').trim()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-gray-900 px-3 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-40"
                >
                  {busy === 'enhance' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                  {runs.enhance?.[meetingId] ? 'Enhance again' : 'Enhance notes'}
                </button>
                {shots.length > 0 && (
                  <div>
                    <p className="mb-2 text-xs font-medium text-gray-500">Screen snapshots</p>
                    <SnapshotStrip
                      shots={shots}
                      onDelete={(id) => {
                        void invoke('snapshot_delete', { id });
                        void updateWorkspace('snapshots', (all) => ({ ...all, [meetingId]: (all[meetingId] ?? []).filter((s) => s.id !== id) }));
                      }}
                    />
                  </div>
                )}
                {runs.enhance?.[meetingId] && (
                  <div className="rounded-lg border border-gray-200 bg-white p-3">
                    <div className="mb-2 flex items-center justify-between">
                      <p className="text-xs font-medium text-gray-500">Enhanced notes</p>
                      <button
                        onClick={() => navigator.clipboard.writeText(runs.enhance[meetingId].output).then(() => toast.success('Copied'))}
                        className="rounded p-1 text-gray-400 hover:text-gray-700"
                        aria-label="Copy enhanced notes"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <Markdown text={runs.enhance[meetingId].output} />
                  </div>
                )}
              </div>
            )}

            {tab === 'ask' && <AskPanel scope={{ kind: 'meeting', meetingId }} autoAsk={pendingAsk} />}

            {tab === 'follow-up' && (
              <div className="space-y-3">
                {followUp ? (
                  <>
                    <pre className="whitespace-pre-wrap rounded-lg border border-gray-200 bg-white p-3 font-sans text-sm leading-6 text-gray-800">{followUp}</pre>
                    <div className="flex flex-wrap gap-2">
                      <button onClick={emailFollowUp} className="inline-flex items-center gap-1.5 rounded-md bg-gray-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-800">
                        <Mail className="h-3.5 w-3.5" /> Open in email{others.length ? ` to ${others.length}` : ''}
                      </button>
                      <button onClick={() => navigator.clipboard.writeText(followUp).then(() => toast.success('Copied'))} className="inline-flex items-center gap-1.5 rounded-md border border-gray-200 px-3 py-1.5 text-xs text-gray-700 hover:border-gray-300">
                        <Copy className="h-3.5 w-3.5" /> Copy
                      </button>
                      <button onClick={() => run('follow-up')} className="inline-flex items-center gap-1.5 rounded-md border border-gray-200 px-3 py-1.5 text-xs text-gray-700 hover:border-gray-300">
                        {busy === 'follow-up' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />} Rewrite
                      </button>
                    </div>
                  </>
                ) : (
                  <button onClick={() => run('follow-up')} disabled={busy !== null} className="inline-flex items-center gap-1.5 rounded-md bg-gray-900 px-3 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50">
                    {busy === 'follow-up' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />} Write the follow-up email
                  </button>
                )}
              </div>
            )}

            {tab === 'agents' && (
              <div className="space-y-3">
                {AGENTS.filter((a) => a.scope === 'meeting').map((agent) => {
                  const result = runs[agent.id]?.[meetingId];
                  return (
                    <div key={agent.id} className="rounded-lg border border-gray-200 bg-white p-3">
                      <div className="flex items-center gap-2">
                        <p className="flex-1 text-sm font-medium text-gray-900">{agent.name}</p>
                        <button onClick={() => run(agent.id)} disabled={busy !== null} className="inline-flex items-center gap-1 rounded-md border border-gray-200 px-2 py-1 text-xs text-gray-700 hover:border-gray-300 disabled:opacity-50">
                          {busy === agent.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />} {result ? 'Run again' : 'Run'}
                        </button>
                      </div>
                      {result ? <Markdown text={result.output} className="mt-2" /> : <p className="mt-1 text-xs text-gray-500">{agent.description}</p>}
                    </div>
                  );
                })}
              </div>
            )}

            {tab === 'details' && (
              <div className="space-y-6">
                <section>
                  <h3 className="mb-2 flex items-center gap-1.5 text-xs font-medium text-gray-500">
                    <Users className="h-3.5 w-3.5" /> Attendees
                  </h3>
                  {others.length ? (
                    <ul className="space-y-1">
                      {others.map((a) => (
                        <li key={a.email} className="text-sm text-gray-800">
                          {a.name ?? a.email} {a.name && <span className="text-xs text-gray-500">{a.email}</span>}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-gray-500">Not linked to a calendar event. Start notes from Coming up to bring attendees in.</p>
                  )}
                  {link?.meetingUrl && (
                    <button onClick={() => openExternal(link.meetingUrl!)} className="mt-2 text-xs text-gray-600 underline underline-offset-2 hover:text-gray-900">
                      Meeting link
                    </button>
                  )}
                </section>
                {callaBooking && (
                  <section>
                    <h3 className="mb-2 flex items-center gap-1.5 text-xs font-medium text-gray-500">
                      <CalendarCheck className="h-3.5 w-3.5" /> Booked through Calla{callaBooking.eventTypeTitle ? `: ${callaBooking.eventTypeTitle}` : ''}
                    </h3>
                    {callaBooking.answers.length ? (
                      <dl className="space-y-2">
                        {callaBooking.answers.map((answer, i) => (
                          <div key={`${i}-${answer.label}`}>
                            <dt className="text-xs text-gray-500">{answer.label}</dt>
                            <dd className="whitespace-pre-wrap text-sm text-gray-800">{answer.value}</dd>
                          </div>
                        ))}
                      </dl>
                    ) : (
                      <p className="text-sm text-gray-500">The guest didn't answer any questions when booking.</p>
                    )}
                    <div className="mt-3 flex flex-wrap gap-3">
                      <button onClick={() => openExternal(callaBooking.bookingUrl)} className="text-xs text-gray-600 underline underline-offset-2 hover:text-gray-900">
                        Open the booking
                      </button>
                      <button
                        onClick={() => void sendToCalla()}
                        disabled={busy === 'calla'}
                        className="inline-flex items-center gap-1 text-xs text-gray-600 underline underline-offset-2 hover:text-gray-900 disabled:opacity-50">
                        {busy === 'calla' && <Loader2 className="h-3 w-3 animate-spin" />}
                        Add these notes to the booking
                      </button>
                    </div>
                  </section>
                )}
                <section>
                  <h3 className="mb-2 flex items-center gap-1.5 text-xs font-medium text-gray-500">
                    <FolderIcon className="h-3.5 w-3.5" /> Folders
                  </h3>
                  {folders.length ? (
                    <div className="flex flex-wrap gap-2">
                      {folders.map((f) => {
                        const inIt = f.meetingIds.includes(meetingId);
                        return (
                          <button key={f.id} onClick={() => toggleFolder(f.id)} className={`rounded-full px-3 py-1 text-xs ${inIt ? 'bg-gray-900 text-white' : 'border border-gray-200 text-gray-700 hover:border-gray-300'}`}>
                            {f.name}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-sm text-gray-500">Create folders on the Folders page.</p>
                  )}
                </section>
                <section>
                  <h3 className="mb-2 flex items-center gap-1.5 text-xs font-medium text-gray-500">
                    <Share2 className="h-3.5 w-3.5" /> Share
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={async () => {
                        const md = await meetingMarkdown(meetingId);
                        await navigator.clipboard.writeText(md);
                        toast.success('Notes copied as Markdown');
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md border border-gray-200 px-3 py-1.5 text-xs text-gray-700 hover:border-gray-300"
                    >
                      <Copy className="h-3.5 w-3.5" /> Copy notes
                    </button>
                    {others.length > 0 && (
                      <button
                        onClick={async () => {
                          const md = await meetingMarkdown(meetingId);
                          void openExternal(`mailto:${encodeURIComponent(others.map((a) => a.email).join(','))}?subject=${encodeURIComponent(`Notes: ${link?.title ?? ''}`)}&body=${encodeURIComponent(md.slice(0, 6000))}`);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-md border border-gray-200 px-3 py-1.5 text-xs text-gray-700 hover:border-gray-300"
                      >
                        <Mail className="h-3.5 w-3.5" /> Email notes to attendees
                      </button>
                    )}
                    <button
                      onClick={async () => {
                        try {
                          const name = await exportMeeting(meetingId);
                          toast.success(`Saved to Downloads/${name}`);
                        } catch (e) {
                          toast.error(String(e));
                        }
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md border border-gray-200 px-3 py-1.5 text-xs text-gray-700 hover:border-gray-300"
                    >
                      <Download className="h-3.5 w-3.5" /> Save as Markdown
                    </button>
                    {sharing.slackWebhook && (
                      <button
                        onClick={async () => {
                          if (!window.confirm('Post these notes to your Slack channel?')) return;
                          try {
                            await sendToSlack(await meetingMarkdown(meetingId), `notes for ${link?.title ?? meetingId}`);
                            toast.success('Posted to Slack');
                          } catch (e) {
                            toast.error(String(e));
                          }
                        }}
                        className="inline-flex items-center gap-1.5 rounded-md border border-gray-200 px-3 py-1.5 text-xs text-gray-700 hover:border-gray-300"
                      >
                        <Send className="h-3.5 w-3.5" /> Share to Slack
                      </button>
                    )}
                  </div>
                  <p className="mt-2 text-xs text-gray-500">Sharing sends these notes outside Minuet; each share is written to the activity log.</p>
                </section>
              </div>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
