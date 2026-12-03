// Turns notes and transcripts exported from other note takers into Minuet meetings. Pure functions, no app imports.
// Granola: Markdown (copied or exported notes, optional "Transcript" section with "Me:" / "Them:" lines).
// Otter: TXT export ("Name  0:42" headers followed by what they said). Captions: SRT or VTT. Anything else: text.

export type ImportSource = 'granola' | 'otter' | 'captions' | 'text';

export type ParsedSegment = { text: string; start_secs: number | null; end_secs: number | null; speaker: string | null };

export type ParsedMeeting = {
  title: string;
  started_at: string | null;
  notes_markdown: string | null;
  segments: ParsedSegment[];
  source: ImportSource;
};

const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
};

function clockToSecs(clock: string): number | null {
  const parts = clock.trim().replace(',', '.').split(':').map(Number);
  if (parts.some((p) => Number.isNaN(p))) return null;
  return parts.reduce((total, p) => total * 60 + p, 0);
}

/** Finds a date (and time, if given) in a line: "2026-11-27", "Nov 27, 2026 10:02AM", "27 November 2026". */
export function findDate(text: string): Date | null {
  const iso = text.match(/\b(20\d{2})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2}))?/);
  if (iso) {
    const d = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), iso[4] ? Number(iso[4]) : 9, iso[5] ? Number(iso[5]) : 0);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const named =
    text.match(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})(?:[,\s]+(?:at\s+)?(\d{1,2}):(\d{2})\s*([AaPp][Mm])?)?/) ??
    null;
  if (named) {
    const month = MONTHS[named[1].slice(0, 4).toLowerCase()] ?? MONTHS[named[1].slice(0, 3).toLowerCase()];
    if (month !== undefined) {
      let hour = named[4] ? Number(named[4]) : 9;
      if (named[6]?.toLowerCase() === 'pm' && hour < 12) hour += 12;
      if (named[6]?.toLowerCase() === 'am' && hour === 12) hour = 0;
      return new Date(Number(named[3]), month, Number(named[2]), hour, named[5] ? Number(named[5]) : 0);
    }
  }
  const dayFirst = text.match(/\b(\d{1,2})\s+([A-Za-z]{3,9})\s+(20\d{2})\b/);
  if (dayFirst) {
    const month = MONTHS[dayFirst[2].slice(0, 3).toLowerCase()];
    if (month !== undefined) return new Date(Number(dayFirst[3]), month, Number(dayFirst[1]), 9, 0);
  }
  return null;
}

function titleFromFileName(fileName: string): string {
  return fileName
    .replace(/\.[^.]+$/, '')
    .replace(/[_]+/g, ' ')
    .replace(/\b(20\d{2}-\d{2}-\d{2})\b/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "Me" and the user's own name are the microphone side; "Them" is the call audio; anyone else keeps their name. */
export function normalizeSpeaker(raw: string | null | undefined, myName: string): string | null {
  if (!raw) return null;
  const name = raw.trim().replace(/^\*+|\*+$/g, '').trim();
  if (!name) return null;
  const lower = name.toLowerCase();
  if (lower === 'me' || lower === 'you' || lower === 'i') return 'mic';
  if (lower === 'them' || lower === 'other' || lower === 'others') return 'system';
  const mine = myName.trim().toLowerCase();
  if (mine && (lower === mine || lower === mine.split(/\s+/)[0])) return 'mic';
  return name.slice(0, 60);
}

const OTTER_HEADER = /^([A-Za-z\p{L}][^\n:]{0,58}?)\s+(\d{1,2}:\d{2}(?::\d{2})?)\s*$/u;
const LINE_WITH_SPEAKER = /^\s*(?:[-*]\s+)?(?:\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s+)?(?:\*\*)?([A-Za-z\p{L}][\p{L}\p{M}' .-]{0,40}?)(?:\*\*)?(?:\s*\((\d{1,2}:\d{2}(?::\d{2})?)\))?:\s+(.+)$/u;

function isOtter(lines: string[]): boolean {
  let headers = 0;
  for (let i = 0; i < lines.length - 1; i++) {
    if (OTTER_HEADER.test(lines[i]) && lines[i + 1].trim() && !OTTER_HEADER.test(lines[i + 1])) headers++;
  }
  return headers >= 2;
}

function parseOtter(lines: string[], myName: string): { segments: ParsedSegment[]; header: string } {
  const segments: ParsedSegment[] = [];
  let current: ParsedSegment | null = null;
  let firstHeader = lines.findIndex((l, i) => OTTER_HEADER.test(l) && (lines[i + 1] ?? '').trim() !== '');
  if (firstHeader < 0) firstHeader = 0;
  for (const line of lines.slice(firstHeader)) {
    const header = line.match(OTTER_HEADER);
    if (header && !/[.!?,]$/.test(header[1])) {
      if (current?.text.trim()) segments.push(current);
      current = { text: '', start_secs: clockToSecs(header[2]), end_secs: null, speaker: normalizeSpeaker(header[1], myName) };
      continue;
    }
    if (current && line.trim()) current.text = `${current.text} ${line.trim()}`.trim();
  }
  if (current?.text.trim()) segments.push(current);
  for (let i = 0; i < segments.length - 1; i++) segments[i].end_secs = segments[i + 1].start_secs;
  return { segments, header: lines.slice(0, firstHeader).join('\n') };
}

function parseCaptions(text: string, myName: string): ParsedSegment[] {
  const blocks = text.replace(/\r/g, '').split(/\n{2,}/);
  const segments: ParsedSegment[] = [];
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim() && !/^WEBVTT/.test(l) && !/^NOTE\b/.test(l));
    const timeIndex = lines.findIndex((l) => l.includes('-->'));
    if (timeIndex < 0) continue;
    const [from, to] = lines[timeIndex].split('-->').map((t) => t.trim().split(/\s+/)[0]);
    let body = lines.slice(timeIndex + 1).join(' ').trim();
    let speaker: string | null = null;
    const voice = body.match(/^<v(?:\.[^ >]*)?\s+([^>]+)>/);
    if (voice) speaker = voice[1];
    body = body.replace(/<[^>]+>/g, '').trim();
    const named = !speaker ? body.match(/^([A-Za-z\p{L}][\p{L}' .-]{0,40}):\s+(.+)$/u) : null;
    if (named) {
      speaker = named[1];
      body = named[2];
    }
    if (!body) continue;
    segments.push({ text: body, start_secs: clockToSecs(from), end_secs: clockToSecs(to), speaker: normalizeSpeaker(speaker, myName) });
  }
  // Captions split sentences into short cues; join back-to-back cues from the same speaker.
  const merged: ParsedSegment[] = [];
  for (const s of segments) {
    const last = merged[merged.length - 1];
    if (last && last.speaker === s.speaker && (s.start_secs ?? 0) - (last.end_secs ?? 0) < 1.5 && last.text.length < 600) {
      last.text = `${last.text} ${s.text}`;
      last.end_secs = s.end_secs;
    } else merged.push({ ...s });
  }
  return merged;
}

function parseSpeakerLines(lines: string[], myName: string): ParsedSegment[] {
  const segments: ParsedSegment[] = [];
  for (const line of lines) {
    const hit = line.match(LINE_WITH_SPEAKER);
    if (hit) {
      const clock = hit[1] ?? hit[3];
      segments.push({ text: hit[4].trim(), start_secs: clock ? clockToSecs(clock) : null, end_secs: null, speaker: normalizeSpeaker(hit[2], myName) });
    } else if (segments.length && line.trim() && !/^#/.test(line)) {
      segments[segments.length - 1].text += ` ${line.trim()}`;
    }
  }
  return segments;
}

/** Share of non-empty lines that look like "Name: what they said". */
function speakerLineShare(lines: string[]): number {
  const filled = lines.filter((l) => l.trim());
  if (!filled.length) return 0;
  return filled.filter((l) => LINE_WITH_SPEAKER.test(l)).length / filled.length;
}

export function parseImport(fileName: string, raw: string, myName = ''): ParsedMeeting {
  const text = raw.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const ext = fileName.toLowerCase().split('.').pop() ?? '';
  let title = titleFromFileName(fileName) || 'Imported meeting';
  let date = findDate(fileName);

  if (ext === 'srt' || ext === 'vtt' || /^WEBVTT/.test(text)) {
    return { title, started_at: date?.toISOString() ?? null, notes_markdown: null, segments: parseCaptions(text, myName), source: 'captions' };
  }

  let body = text;
  // Markdown front matter (title:, date:).
  const front = body.match(/^---\n([\s\S]*?)\n---\n?/);
  if (front) {
    const t = front[1].match(/^title:\s*["']?(.+?)["']?\s*$/m);
    if (t) title = t[1];
    const d = front[1].match(/^(?:date|created|created_at):\s*["']?(.+?)["']?\s*$/m);
    if (d) date = findDate(d[1]) ?? date;
    body = body.slice(front[0].length);
  }
  const lines = body.split('\n');

  if (ext === 'txt' && isOtter(lines)) {
    const { segments, header } = parseOtter(lines, myName);
    const headerLines = header.split('\n').map((l) => l.trim()).filter(Boolean);
    if (headerLines[0] && !findDate(headerLines[0]) && headerLines[0].length < 120) title = headerLines[0];
    date = findDate(header) ?? date;
    return { title, started_at: date?.toISOString() ?? null, notes_markdown: null, segments, source: 'otter' };
  }

  let heading = lines.find((l) => /^#\s+\S/.test(l));
  if (heading) title = heading.replace(/^#\s+/, '').trim();
  else {
    // Plain notes: a short first line is the title.
    const first = lines.find((l) => l.trim());
    if (first && first.trim().length <= 80 && !LINE_WITH_SPEAKER.test(first) && !/^[-*]\s/.test(first)) {
      title = first.trim();
      heading = first;
    }
  }
  date = findDate(lines.slice(0, 12).join('\n')) ?? date;

  // A "Transcript" heading splits notes from the transcript (Granola's copy and export put it last).
  const transcriptAt = lines.findIndex((l) => /^\s*(?:#{1,6}\s*)?(?:\*\*)?(?:full\s+)?transcript(?:\*\*)?:?\s*$/i.test(l));
  let noteLines = lines;
  let transcriptLines: string[] = [];
  if (transcriptAt >= 0) {
    noteLines = lines.slice(0, transcriptAt);
    transcriptLines = lines.slice(transcriptAt + 1);
  } else if (speakerLineShare(lines) > 0.6) {
    noteLines = [];
    transcriptLines = lines;
  }
  const notes = noteLines
    .filter((l) => l !== heading)
    .join('\n')
    .trim();
  const segments = parseSpeakerLines(transcriptLines, myName);
  const source: ImportSource = ext === 'md' || ext === 'markdown' || /^#{1,3}\s/m.test(notes) ? 'granola' : 'text';
  return { title, started_at: date?.toISOString() ?? null, notes_markdown: notes || null, segments, source };
}
