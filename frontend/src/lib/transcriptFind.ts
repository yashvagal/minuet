/** Finding transcript lines: plain search, and the line a sentence of the notes most likely came from. */

const STOP = new Set(
  'the a an and or of to in on for with is are was were be been it this that we i you they he she our your their at by from as but not so if then than about into over just also will would can could should has have had do does did there here what which who when where how all any some more most very'.split(' ')
);

function words(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'.%$-]*/gu) ?? []).map((w) => w.replace(/[.'-]+$/, '')).filter((w) => w.length > 1 && !STOP.has(w));
}

/** Indexes of lines containing the search text (case-insensitive). */
export function searchLines(lines: { text: string }[], query: string): number[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const out: number[] = [];
  lines.forEach((line, i) => {
    if (line.text.toLowerCase().includes(q)) out.push(i);
  });
  return out;
}

/**
 * The line that best matches a passage from the notes, by shared meaningful words (numbers and names count
 * double), looking at each line together with the next one since a point often spans two lines. Null when
 * nothing shares enough words.
 */
export function bestMatchingLine<T extends { text: string }>(lines: T[], passage: string): number | null {
  const wanted = Array.from(new Set(words(passage)));
  if (!wanted.length) return null;
  const weight = (w: string) => (/\d/.test(w) ? 2 : 1);
  const total = wanted.reduce((sum, w) => sum + weight(w), 0);
  let best: number | null = null;
  let bestScore = 0;
  const scoreOf = (text: string) => {
    const have = new Set(words(text));
    let score = 0;
    for (const w of wanted) if (have.has(w)) score += weight(w);
    return score / total;
  };
  for (let i = 0; i < lines.length; i++) {
    // A line on its own wins over the same words spread across it and the next one.
    const ratio = Math.max(scoreOf(lines[i].text), 0.9 * scoreOf(`${lines[i].text} ${lines[i + 1]?.text ?? ''}`));
    if (ratio > bestScore) {
      bestScore = ratio;
      best = i;
    }
  }
  return bestScore >= 0.34 ? best : null;
}
