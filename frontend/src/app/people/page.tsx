'use client';

import React, { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Building2, Loader2, Search, Sparkles, User } from 'lucide-react';
import { toast } from 'sonner';
import { PageShell } from '@/components/workspace/PageShell';
import { Markdown } from '@/components/workspace/Markdown';
import { Input } from '@/components/ui/input';
import { BASE_SYSTEM, complete, gatherContext } from '@/lib/workspace/ai';
import { useCalendar } from '@/lib/workspace/calendar';
import { BUILT_IN_RECIPES } from '@/lib/workspace/recipes';
import { useWorkspace } from '@/lib/workspace/store';

const PERSONAL_DOMAINS = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com']);

type Person = {
  email: string;
  name: string;
  company: string | null;
  meetings: { id: string; title: string; start: string }[];
  next: { title: string; start: string } | null;
};

function companyOf(email: string): string | null {
  const domain = email.split('@')[1]?.toLowerCase();
  if (!domain || PERSONAL_DOMAINS.has(domain)) return null;
  const base = domain.split('.').slice(-2, -1)[0] ?? domain;
  return base.charAt(0).toUpperCase() + base.slice(1);
}

export default function PeoplePage() {
  const router = useRouter();
  const [links] = useWorkspace('meetingLinks');
  const { upcoming } = useCalendar();
  const [query, setQuery] = useState('');
  const [view, setView] = useState<'people' | 'companies'>('people');
  const [open, setOpen] = useState<string | null>(null);
  const [briefs, setBriefs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const people = useMemo(() => {
    const map = new Map<string, Person>();
    const touch = (email: string, name: string | null) => {
      const key = email.toLowerCase();
      const person = map.get(key) ?? { email: key, name: name || key.split('@')[0], company: companyOf(key), meetings: [], next: null };
      if (name && person.name === key.split('@')[0]) person.name = name;
      map.set(key, person);
      return person;
    };
    for (const [meetingId, link] of Object.entries(links)) {
      for (const a of link.attendees) {
        if (a.self) continue;
        touch(a.email, a.name).meetings.push({ id: meetingId, title: link.title, start: link.start });
      }
    }
    for (const event of upcoming) {
      for (const a of event.attendees) {
        if (a.self) continue;
        const person = touch(a.email, a.name);
        if (!person.next || event.start < person.next.start) person.next = { title: event.title, start: event.start };
      }
    }
    const list = Array.from(map.values());
    for (const p of list) p.meetings.sort((x, y) => y.start.localeCompare(x.start));
    return list.sort((a, b) => b.meetings.length - a.meetings.length || a.name.localeCompare(b.name));
  }, [links, upcoming]);

  const filtered = people.filter((p) => `${p.name} ${p.email} ${p.company ?? ''}`.toLowerCase().includes(query.toLowerCase()));

  const companies = useMemo(() => {
    const map = new Map<string, Person[]>();
    for (const p of filtered) {
      if (!p.company) continue;
      map.set(p.company, [...(map.get(p.company) ?? []), p]);
    }
    return Array.from(map.entries()).sort((a, b) => b[1].length - a[1].length);
  }, [filtered]);

  const brief = async (key: string, meetingIds: string[], label: string) => {
    setBusy(key);
    try {
      const { text, used } = await gatherContext(label, { meetingIds, maxMeetings: 6 });
      if (!used.length) throw new Error('No meeting notes with them yet.');
      const prompt = BUILT_IN_RECIPES.find((r) => r.slug === 'prep')?.prompt ?? '';
      const reply = await complete(BASE_SYSTEM, `${text}\n\nPerson or company: ${label}\n\n${prompt}`);
      setBriefs((b) => ({ ...b, [key]: reply.text }));
    } catch (error) {
      toast.error("Couldn't write the brief", { description: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  const MeetingLinks = ({ person }: { person: Person }) => (
    <ul className="mt-2 space-y-1">
      {person.meetings.slice(0, 8).map((m) => (
        <li key={m.id}>
          <button onClick={() => router.push(`/meeting-details?id=${m.id}`)} className="text-xs text-gray-700 underline-offset-2 hover:underline">
            {new Date(m.start).toLocaleDateString([], { month: 'short', day: 'numeric' })} · {m.title}
          </button>
        </li>
      ))}
    </ul>
  );

  return (
    <PageShell title="People" description="Everyone you've met with, from the attendees of meetings you took notes in and your upcoming calendar.">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[16rem] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search people and companies" className="pl-8" aria-label="Search people" />
        </div>
        {(['people', 'companies'] as const).map((v) => (
          <button key={v} onClick={() => setView(v)} className={`rounded-full px-3 py-1.5 text-xs capitalize ${view === v ? 'bg-gray-900 text-white' : 'border border-gray-200 bg-white text-gray-700'}`}>
            {v}
          </button>
        ))}
      </div>

      {people.length === 0 ? (
        <div className="rounded-xl border border-gray-200 bg-white p-6 text-sm text-gray-600">
          People appear here when you take notes in meetings started from your calendar. Connect a calendar in Settings, then use Start notes on a meeting.
        </div>
      ) : view === 'people' ? (
        <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
          {filtered.map((person) => (
            <li key={person.email} className="px-4 py-3">
              <div className="flex items-center gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gray-100 text-xs font-semibold text-gray-700">
                  {person.name.charAt(0).toUpperCase() || <User className="h-4 w-4" />}
                </span>
                <button onClick={() => setOpen(open === person.email ? null : person.email)} className="min-w-0 flex-1 text-left">
                  <p className="truncate text-sm font-medium text-gray-900">{person.name}</p>
                  <p className="truncate text-xs text-gray-500">
                    {person.company ? `${person.company} · ` : ''}
                    {person.meetings.length} meeting{person.meetings.length === 1 ? '' : 's'}
                    {person.meetings[0] ? ` · last ${new Date(person.meetings[0].start).toLocaleDateString([], { month: 'short', day: 'numeric' })}` : ''}
                    {person.next ? ` · next ${new Date(person.next.start).toLocaleDateString([], { month: 'short', day: 'numeric' })}` : ''}
                  </p>
                </button>
                {person.meetings.length > 0 && (
                  <button onClick={() => brief(person.email, person.meetings.map((m) => m.id), `${person.name} <${person.email}>`)} className="inline-flex items-center gap-1 rounded-md border border-gray-200 px-2 py-1 text-xs text-gray-700 hover:border-gray-300">
                    {busy === person.email ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />} Prep me
                  </button>
                )}
              </div>
              {(open === person.email || briefs[person.email]) && (
                <div className="ml-11 mt-2">
                  <p className="text-xs text-gray-500">{person.email}</p>
                  <MeetingLinks person={person} />
                  {briefs[person.email] && <Markdown text={briefs[person.email]} className="mt-3 rounded-md border border-gray-200 p-3" />}
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
          {companies.map(([company, members]) => {
            const meetingIds = Array.from(new Set(members.flatMap((m) => m.meetings.map((x) => x.id))));
            return (
              <li key={company} className="px-4 py-3">
                <div className="flex items-center gap-3">
                  <Building2 className="h-4 w-4 text-gray-500" />
                  <p className="flex-1 text-sm font-medium text-gray-900">
                    {company} <span className="font-normal text-gray-500">· {members.length} people · {meetingIds.length} meetings</span>
                  </p>
                  {meetingIds.length > 0 && (
                    <button onClick={() => brief(`co:${company}`, meetingIds, company)} className="inline-flex items-center gap-1 rounded-md border border-gray-200 px-2 py-1 text-xs text-gray-700 hover:border-gray-300">
                      {busy === `co:${company}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />} Account brief
                    </button>
                  )}
                </div>
                <p className="ml-7 mt-1 text-xs text-gray-500">{members.map((m) => m.name).join(', ')}</p>
                {briefs[`co:${company}`] && <Markdown text={briefs[`co:${company}`]} className="ml-7 mt-3 rounded-md border border-gray-200 p-3" />}
              </li>
            );
          })}
          {companies.length === 0 && <li className="px-4 py-6 text-sm text-gray-500">No work email domains yet.</li>}
        </ul>
      )}
    </PageShell>
  );
}
