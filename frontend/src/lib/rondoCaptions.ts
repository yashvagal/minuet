export interface TapCaptionEvent {
  index: number;
  name: string;
  text: string;
  final: boolean;
  start: number;
}

/** Live captions shown on the page: finished lines plus at most one in-progress line per speaker. */
export function mergeCaption(lines: TapCaptionEvent[], next: TapCaptionEvent, keep = 200): TapCaptionEvent[] {
  const out = lines.filter((l) => l.final || l.index !== next.index);
  out.push(next);
  out.sort((a, b) => Number(!a.final) - Number(!b.final) || a.start - b.start);
  const finals = out.filter((l) => l.final);
  const live = out.filter((l) => !l.final);
  return [...finals.slice(-keep), ...live];
}
