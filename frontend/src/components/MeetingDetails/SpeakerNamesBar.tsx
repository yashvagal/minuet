"use client";

import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Check, UserRound } from 'lucide-react';
import { toast } from 'sonner';

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { readWorkspace } from '@/lib/workspace/store';
import { autoNameSpeakers } from '@/lib/workspace/speakerNames';
import { isUnnamedVoice, speakerDisplay, unnamedVoices } from '@/lib/speakers';
import type { TranscriptSegmentData } from '@/types';

interface SpeakerNamesBarProps {
  meetingId: string;
  segments: TranscriptSegmentData[];
  onRenamed?: () => Promise<void>;
}

type Voice = { raw: string; label: string; sample: string };

/** Call voices in this meeting (unnamed ones first), each with a line they said to help tell who it is. */
function voicesIn(segments: TranscriptSegmentData[]): Voice[] {
  const count = unnamedVoices(segments.map((s) => s.speaker)).length;
  const seen = new Map<string, Voice>();
  for (const s of segments) {
    const raw = s.speaker?.trim();
    if (!raw || raw === 'mic' || raw === 'system' || seen.has(raw)) continue;
    const sample = s.text.trim();
    seen.set(raw, { raw, label: speakerDisplay(raw, count) ?? raw, sample: sample.length > 90 ? `${sample.slice(0, 90)}...` : sample });
  }
  return Array.from(seen.values()).sort((a, b) => Number(isUnnamedVoice(b.raw)) - Number(isUnnamedVoice(a.raw)));
}

/**
 * "Who's who" row above the transcript: each voice told apart on the call can be given a name, picked from
 * the calendar invite or typed. Naming rewrites that voice's lines, so notes, exports and Ask use the name.
 */
export function SpeakerNamesBar({ meetingId, segments, onRenamed }: SpeakerNamesBarProps) {
  const voices = useMemo(() => voicesIn(segments), [segments]);
  const invited = useMemo(() => {
    const link = readWorkspace('meetingLinks')[meetingId];
    return (link?.attendees ?? []).filter((a) => !a.self).map((a) => a.name || a.email.split('@')[0]);
  }, [meetingId]);
  const autoTried = useRef<string | null>(null);

  // A one-on-one recorded before its calendar link was saved still gets its name once the meeting is opened.
  useEffect(() => {
    const link = readWorkspace('meetingLinks')[meetingId];
    if (!link || autoTried.current === meetingId || !voices.some((v) => isUnnamedVoice(v.raw))) return;
    if (link.attendees.filter((a) => !a.self).length !== 1) return;
    autoTried.current = meetingId;
    void autoNameSpeakers(meetingId, link).then(() => onRenamed?.());
  }, [meetingId, voices, onRenamed]);

  if (voices.length === 0) return null;
  const waiting = voices.some((v) => isUnnamedVoice(v.raw));

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-gray-200 px-4 py-2">
      <span className="text-xs text-gray-500">{waiting ? 'Who said what' : 'Speakers'}</span>
      {voices.map((v) => (
        <VoiceChip key={v.raw} meetingId={meetingId} voice={v} invited={invited} onRenamed={onRenamed} />
      ))}
    </div>
  );
}

function VoiceChip({
  meetingId,
  voice,
  invited,
  onRenamed,
}: {
  meetingId: string;
  voice: Voice;
  invited: string[];
  onRenamed?: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const unnamed = isUnnamedVoice(voice.raw);

  async function save(to: string) {
    const clean = to.trim();
    if (!clean || clean === voice.raw) return;
    setSaving(true);
    try {
      await invoke<number>('transcripts_rename_speaker', { meetingId, from: voice.raw, to: clean });
      setOpen(false);
      setName('');
      await onRenamed?.();
    } catch (e) {
      toast.error(typeof e === 'string' ? e : "Couldn't rename that speaker.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={unnamed ? `Name ${voice.label}` : `Rename ${voice.label}`}
          className={`inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-xs transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
            unnamed
              ? 'border-dashed border-gray-300 text-gray-700 hover:border-gray-400 hover:bg-gray-50'
              : 'border-gray-200 bg-gray-50 text-gray-800 hover:bg-gray-100'
          }`}
        >
          <UserRound className="h-3.5 w-3.5 text-gray-400" aria-hidden />
          {voice.label}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-3">
        <p className="text-xs text-gray-500">{unnamed ? `Who is ${voice.label}?` : `Rename ${voice.label}`}</p>
        {voice.sample && <p className="mt-1 text-sm text-gray-700">&ldquo;{voice.sample}&rdquo;</p>}
        {invited.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {invited.map((person) => (
              <button
                key={person}
                type="button"
                disabled={saving}
                onClick={() => save(person)}
                className="inline-flex min-h-8 items-center gap-1 rounded-full border border-gray-200 px-2.5 text-xs text-gray-800 hover:bg-gray-50 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                {person === voice.raw && <Check className="h-3 w-3" aria-hidden />}
                {person}
              </button>
            ))}
          </div>
        )}
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save(name);
          }}
        >
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Type a name"
            maxLength={60}
            aria-label="Speaker name"
            className="min-w-0 flex-1 rounded-md border border-gray-200 px-2.5 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-indigo-500"
          />
          <button
            type="submit"
            disabled={saving || !name.trim()}
            className="shrink-0 rounded-md bg-gray-900 px-3 py-1.5 text-sm text-white hover:bg-gray-800 disabled:opacity-40"
          >
            Save
          </button>
        </form>
        <p className="mt-2 text-xs text-gray-500">Changes every line this voice said in this meeting.</p>
      </PopoverContent>
    </Popover>
  );
}
