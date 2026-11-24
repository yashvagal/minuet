'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowUp, CalendarPlus, Copy, Loader2, Mail, Send, Slash, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { BASE_SYSTEM, complete, gatherContext, loadMeeting, meetingAsText } from '@/lib/workspace/ai';
import { BUILT_IN_RECIPES, STAGE_LABELS, findRecipe } from '@/lib/workspace/recipes';
import { readWorkspace, updateWorkspace, useWorkspace } from '@/lib/workspace/store';
import type { ChatMessage, MeetingListItem, Recipe } from '@/lib/workspace/types';
import { Markdown } from './Markdown';
import { openCalendarDraft, openEmailDraft, sendToSlack } from '@/lib/workspace/sharing';

type Scope = { kind: 'all' } | { kind: 'meeting'; meetingId: string } | { kind: 'folder'; folderId: string };

function threadId(scope: Scope) {
  if (scope.kind === 'meeting') return `meeting:${scope.meetingId}`;
  if (scope.kind === 'folder') return `folder:${scope.folderId}`;
  return 'all';
}

const SUGGESTIONS: Record<Scope['kind'], string[]> = {
  all: ['What did I commit to this week?', 'What are the open questions across my meetings?', 'Who have I met with most this month?'],
  meeting: ['What were the key decisions?', 'What do I need to do next?', 'What did they push back on?'],
  folder: ['Summarize where this stands', 'What is still unresolved?', 'What changed over time?'],
};

export function AskPanel({ scope, compact = false }: { scope: Scope; compact?: boolean }) {
  const router = useRouter();
  const id = threadId(scope);
  const [chats] = useWorkspace('chats');
  const [custom] = useWorkspace('customRecipes');
  const [sharing] = useWorkspace('sharing');
  const slackReady = !!sharing.slackWebhook;
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [sources, setSources] = useState<Record<number, MeetingListItem[]>>({});
  const [menuIndex, setMenuIndex] = useState(0);
  const endRef = useRef<HTMLDivElement | null>(null);
  const messages = chats[id]?.messages ?? [];

  const recipes = useMemo(() => [...custom, ...BUILT_IN_RECIPES], [custom]);
  const slashQuery = input.startsWith('/') ? input.slice(1).toLowerCase() : null;
  const menu = slashQuery === null ? [] : recipes.filter((r) => r.name.toLowerCase().includes(slashQuery) || r.slug.includes(slashQuery));

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, busy]);

  const append = (message: ChatMessage) =>
    updateWorkspace('chats', (all) => {
      const thread = all[id] ?? { id, scope: scope.kind, scopeId: scope.kind === 'meeting' ? scope.meetingId : scope.kind === 'folder' ? scope.folderId : undefined, messages: [] };
      return { ...all, [id]: { ...thread, messages: [...thread.messages, message].slice(-60) } };
    });

  const ask = async (question: string, recipe?: Recipe) => {
    const text = question.trim();
    if (!text || busy) return;
    setInput('');
    setBusy(true);
    await append({ role: 'user', text: recipe ? recipe.name : text, at: new Date().toISOString(), recipe: recipe?.slug });
    try {
      let context = '';
      let used: MeetingListItem[] = [];
      if (scope.kind === 'meeting') {
        const meeting = await loadMeeting(scope.meetingId);
        if (!meeting) throw new Error('This meeting no longer exists.');
        context = meetingAsText(meeting, readWorkspace('meetingLinks')[scope.meetingId]);
      } else {
        const folder = scope.kind === 'folder' ? readWorkspace('folders').find((f) => f.id === scope.folderId) : undefined;
        const sinceDays = recipe?.slug === 'weekly' ? 7 : undefined;
        const gathered = await gatherContext(recipe ? '' : text, { meetingIds: folder?.meetingIds, sinceDays, maxMeetings: recipe ? 12 : 8 });
        context = gathered.text;
        used = gathered.used;
        if (!used.length) throw new Error(folder ? 'This folder has no meetings yet.' : 'No meetings match that yet. Record a meeting first, or ask in other words.');
      }
      const history = readWorkspace('chats')[id]?.messages.slice(-7, -1) ?? [];
      const historyText = history.length
        ? `Earlier in this conversation:\n${history.map((m) => `${m.role === 'user' ? 'Me' : 'Minuet'}: ${m.text.slice(0, 1500)}`).join('\n')}\n\n`
        : '';
      const reply = await complete(BASE_SYSTEM, `${context}\n\n${historyText}${recipe ? recipe.prompt : `Question: ${text}`}`);
      const index = (readWorkspace('chats')[id]?.messages.length ?? 0);
      setSources((current) => ({ ...current, [index]: used }));
      await append({ role: 'assistant', text: reply.text || 'No answer came back. Try again.', at: new Date().toISOString() });
    } catch (error) {
      await append({ role: 'assistant', text: `Couldn't answer: ${error instanceof Error ? error.message : String(error)}`, at: new Date().toISOString() });
    } finally {
      setBusy(false);
    }
  };

  const runRecipe = (recipe: Recipe) => {
    setInput('');
    void ask(recipe.prompt, recipe);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (menu.length) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setMenuIndex((i) => (i + 1) % menu.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setMenuIndex((i) => (i - 1 + menu.length) % menu.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        runRecipe(menu[Math.min(menuIndex, menu.length - 1)]);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      const recipe = input.startsWith('/') ? findRecipe(input.slice(1).trim(), custom) : undefined;
      if (recipe) runRecipe(recipe);
      else void ask(input);
    }
  };

  const clear = () =>
    updateWorkspace('chats', (all) => {
      const next = { ...all };
      delete next[id];
      return next;
    });

  const stageRecipes = BUILT_IN_RECIPES.filter((r) => (scope.kind === 'meeting' ? r.stage !== 'anytime' && r.stage !== 'before' : true)).slice(0, compact ? 4 : 6);

  return (
    <div className={`flex min-h-0 flex-col ${compact ? '' : 'h-full'}`}>
      <div className={`min-h-0 flex-1 space-y-4 overflow-y-auto ${compact ? 'max-h-[28rem]' : ''}`}>
        {messages.length === 0 && (
          <div className="space-y-4 py-2">
            <div className="flex flex-wrap gap-2">
              {SUGGESTIONS[scope.kind].map((suggestion) => (
                <button key={suggestion} onClick={() => ask(suggestion)} className="rounded-full border border-gray-200 bg-white px-3 py-1.5 text-xs text-gray-700 hover:border-gray-300 hover:text-gray-900">
                  {suggestion}
                </button>
              ))}
            </div>
            <div>
              <p className="mb-2 text-xs font-medium text-gray-500">Recipes</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {stageRecipes.map((recipe) => (
                  <button key={recipe.slug} onClick={() => runRecipe(recipe)} className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-left hover:border-gray-300">
                    <span className="block text-sm font-medium text-gray-900">/{recipe.slug}</span>
                    <span className="block text-xs text-gray-500">{recipe.description}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
        {messages.map((message, index) =>
          message.role === 'user' ? (
            <div key={index} className="flex justify-end">
              <p className="max-w-[85%] rounded-2xl rounded-br-md bg-gray-900 px-3.5 py-2 text-sm text-white">
                {message.recipe ? <span className="font-mono">/{message.recipe}</span> : message.text}
              </p>
            </div>
          ) : (
            <div key={index} className="group">
              <Markdown text={message.text} />
              <div className="mt-1 flex flex-wrap items-center gap-2">
                {(sources[index] ?? []).map((source) => (
                  <button key={source.id} onClick={() => router.push(`/meeting-details?id=${source.id}`)} className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] text-gray-600 hover:bg-gray-200">
                    {source.title}
                  </button>
                ))}
                <button
                  onClick={() => navigator.clipboard.writeText(message.text).then(() => toast.success('Copied'))}
                  className="rounded p-1 text-gray-500 hover:text-ink"
                  aria-label="Copy answer"
                  title="Copy"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => {
                    const first = message.text.match(/^\s*Subject:\s*(.+)$/im);
                    const body = message.text.replace(/^\s*Subject:.*\n+/i, '');
                    void openEmailDraft(first?.[1]?.trim() ?? 'Notes from Minuet', body);
                  }}
                  className="rounded p-1 text-gray-500 hover:text-ink"
                  aria-label="Draft an email with this"
                  title="Draft email"
                >
                  <Mail className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => void openCalendarDraft('Follow-up', message.text)}
                  className="rounded p-1 text-gray-500 hover:text-ink"
                  aria-label="Create a calendar event from this"
                  title="Add to calendar"
                >
                  <CalendarPlus className="h-3.5 w-3.5" />
                </button>
                {slackReady && (
                  <button
                    onClick={async () => {
                      if (!window.confirm('Post this answer to your Slack channel?')) return;
                      try {
                        await sendToSlack(message.text, 'Ask Minuet answer');
                        toast.success('Posted to Slack');
                      } catch (e) {
                        toast.error(String(e));
                      }
                    }}
                    className="rounded p-1 text-gray-500 hover:text-ink"
                    aria-label="Share to Slack"
                    title="Share to Slack"
                  >
                    <Send className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          )
        )}
        {busy && (
          <p className="flex items-center gap-2 text-sm text-gray-500">
            <Loader2 className="h-4 w-4 animate-spin" /> Reading your notes
          </p>
        )}
        <div ref={endRef} />
      </div>

      <div className="relative mt-3">
        {menu.length > 0 && (
          <div className="absolute bottom-full left-0 right-0 mb-2 max-h-72 overflow-y-auto rounded-lg border border-gray-200 bg-white p-1 shadow-lg">
            {(['before', 'during', 'after', 'anytime'] as const).map((stage) => {
              const items = menu.filter((r) => r.stage === stage);
              if (!items.length) return null;
              return (
                <div key={stage}>
                  <p className="px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-gray-400">{STAGE_LABELS[stage]}</p>
                  {items.map((recipe) => {
                    const active = menu.indexOf(recipe) === menuIndex;
                    return (
                      <button
                        key={recipe.slug}
                        onMouseEnter={() => setMenuIndex(menu.indexOf(recipe))}
                        onClick={() => runRecipe(recipe)}
                        className={`flex w-full items-baseline gap-2 rounded-md px-2 py-1.5 text-left ${active ? 'bg-gray-100' : ''}`}
                      >
                        <span className="font-mono text-sm text-gray-900">/{recipe.slug}</span>
                        <span className="truncate text-xs text-gray-500">{recipe.description}</span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}
        <div className="flex items-end gap-2 rounded-xl border border-gray-200 bg-white p-2 focus-within:border-gray-400">
          <textarea
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setMenuIndex(0);
            }}
            onKeyDown={onKeyDown}
            rows={1}
            placeholder={scope.kind === 'meeting' ? 'Ask about this meeting, or type / for recipes' : 'Ask anything about your meetings, or type / for recipes'}
            className="max-h-40 min-h-[2.25rem] flex-1 resize-none bg-transparent px-2 py-1.5 text-sm outline-none placeholder:text-gray-400"
            aria-label="Ask Minuet"
          />
          {messages.length > 0 && (
            <button onClick={clear} className="rounded-lg p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-700" aria-label="Clear conversation">
              <Trash2 className="h-4 w-4" />
            </button>
          )}
          <button onClick={() => setInput('/')} className="rounded-lg p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-700" aria-label="Show recipes">
            <Slash className="h-4 w-4" />
          </button>
          <button
            onClick={() => {
              const recipe = input.startsWith('/') ? findRecipe(input.slice(1).trim(), custom) : undefined;
              if (recipe) runRecipe(recipe);
              else void ask(input);
            }}
            disabled={busy || !input.trim()}
            className="rounded-lg bg-gray-900 p-2 text-white hover:bg-gray-800 disabled:opacity-40"
            aria-label="Send"
          >
            <ArrowUp className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
