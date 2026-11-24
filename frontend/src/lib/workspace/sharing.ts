import { invoke } from '@tauri-apps/api/core';
import { BaseDirectory, writeTextFile } from '@tauri-apps/plugin-fs';
import { listMeetings, loadMeeting } from './ai';
import { audit } from './privacy';
import { readWorkspace, updateWorkspace } from './store';
import type { MeetingBundle, MeetingLink } from './types';
import { httpFetch } from './calendar/sources';

function safeFileName(text: string): string {
  return text.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Meeting';
}

/** One meeting as Markdown: title, date, people, your notes, summary and action items. Transcript optional. */
export function meetingMarkdown(meeting: MeetingBundle, link?: MeetingLink, options: { transcript?: boolean } = {}): string {
  const lines: string[] = [`# ${meeting.title}`, '', `${new Date(meeting.started_at).toLocaleString()}${meeting.duration_minutes ? ` · ${Math.round(meeting.duration_minutes)} min` : ''}`];
  if (link?.attendees.length) lines.push(`With: ${link.attendees.filter((a) => !a.self).map((a) => a.name ?? a.email).join(', ')}`);
  const mine = readWorkspace('myNotes')[meeting.id] || meeting.notes_markdown;
  if (mine?.trim()) lines.push('', '## My notes', '', mine.trim());
  if (meeting.summary_markdown?.trim()) lines.push('', meeting.summary_markdown.trim());
  const actions = readWorkspace('actionItems').filter((a) => a.meetingId === meeting.id);
  if (actions.length) {
    lines.push('', '## Action items', '');
    for (const a of actions) lines.push(`- [${a.done ? 'x' : ' '}] ${a.text}${a.owner ? ` (${a.owner})` : ''}${a.due ? `, due ${a.due}` : ''}`);
  }
  if (options.transcript && meeting.transcript.length) {
    lines.push('', '## Transcript', '');
    for (const t of meeting.transcript) lines.push(`${t.speaker ? `**${t.speaker}:** ` : ''}${t.text}`);
  }
  return lines.join('\n') + '\n';
}

/** Saves one meeting to the Downloads folder as Markdown and returns the file name. */
export async function exportMeeting(meetingId: string, options: { transcript?: boolean } = {}): Promise<string> {
  const meeting = await loadMeeting(meetingId);
  if (!meeting) throw new Error('That meeting no longer exists.');
  const name = `Minuet - ${safeFileName(meeting.title)} - ${meeting.started_at.slice(0, 10)}.md`;
  await writeTextFile(name, meetingMarkdown(meeting, readWorkspace('meetingLinks')[meetingId], options), { baseDir: BaseDirectory.Download });
  await audit('note_exported', `${meeting.title} (${meetingId})${options.transcript ? ' with transcript' : ''} to Downloads`);
  return name;
}

const csv = (value: string) => `"${value.replace(/"/g, '""')}"`;

/** Every meeting as one CSV in Downloads, for backups or moving to another tool. */
export async function exportAllMeetings(): Promise<{ name: string; count: number }> {
  const meetings = await listMeetings();
  const rows = ['title,date,minutes,my_notes,summary,action_items'];
  for (const item of meetings) {
    const m = await loadMeeting(item.id);
    if (!m) continue;
    const mine = readWorkspace('myNotes')[m.id] || m.notes_markdown || '';
    const actions = readWorkspace('actionItems').filter((a) => a.meetingId === m.id).map((a) => a.text);
    rows.push([m.title, m.started_at, String(Math.round(m.duration_minutes ?? 0)), mine, m.summary_markdown ?? '', actions.join('; ')].map(csv).join(','));
  }
  const name = `Minuet export ${new Date().toISOString().slice(0, 10)}.csv`;
  await writeTextFile(name, rows.join('\n') + '\n', { baseDir: BaseDirectory.Download });
  await audit('all_notes_exported', `${meetings.length} meetings to Downloads`);
  return { name, count: meetings.length };
}

export function isSlackWebhook(url: string): boolean {
  return /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+$/.test(url.trim());
}

/** Posts text to the Slack channel behind the user's incoming webhook. */
export async function sendToSlack(text: string, what: string): Promise<void> {
  const url = readWorkspace('sharing').slackWebhook.trim();
  if (!isSlackWebhook(url)) throw new Error('Add a Slack webhook in Settings > Sharing first.');
  const response = await httpFetch(url, { method: 'POST', body: { text: text.slice(0, 39_000) } });
  if (response.status >= 300) throw new Error(`Slack said no (${response.status}).`);
  await audit('shared_to_slack', what);
}

/** Opens the user's email app with a draft. Nothing is sent until they press send. */
export async function openEmailDraft(subject: string, body: string, to: string[] = []): Promise<void> {
  const url = `mailto:${to.map(encodeURIComponent).join(',')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body.slice(0, 1800))}`;
  await invoke('open_external_url', { url });
}

/** Opens Google Calendar's new-event page prefilled; the user reviews and saves it there. */
export async function openCalendarDraft(title: string, details: string): Promise<void> {
  const url = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(title)}&details=${encodeURIComponent(details.slice(0, 1500))}`;
  await invoke('open_external_url', { url });
}

/** Tells the user's webhooks once per meeting that its notes are ready. https only. */
export async function notifyWebhooks(meeting: MeetingBundle): Promise<void> {
  const sharing = readWorkspace('sharing');
  const urls = sharing.webhooks.map((u) => u.trim()).filter((u) => u.startsWith('https://'));
  if (!urls.length || sharing.notifiedMeetings.includes(meeting.id)) return;
  await updateWorkspace('sharing', (s) => ({ ...s, notifiedMeetings: [...s.notifiedMeetings.slice(-500), meeting.id] }));
  const payload = {
    event: 'note.ready',
    meeting: {
      id: meeting.id,
      title: meeting.title,
      started_at: meeting.started_at,
      duration_minutes: meeting.duration_minutes,
      summary_markdown: meeting.summary_markdown,
      action_items: readWorkspace('actionItems').filter((a) => a.meetingId === meeting.id).map((a) => ({ text: a.text, owner: a.owner, due: a.due })),
    },
  };
  for (const url of urls) {
    try {
      const response = await httpFetch(url, { method: 'POST', body: payload });
      await audit('webhook_sent', `${new URL(url).host}: ${meeting.title} (${response.status})`);
    } catch (error) {
      console.warn('Webhook failed', error);
      await audit('webhook_failed', `${new URL(url).host}: ${meeting.title}`);
    }
  }
}
