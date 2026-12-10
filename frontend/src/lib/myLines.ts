/** Which lines of the AI notes came from what the user typed during the meeting. */

function words(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'%$.-]*/gu) ?? []).map((w) => w.replace(/[.'-]+$/, '')).filter((w) => w.length > 1);
}

/**
 * A matcher for one meeting's typed notes: a line of the AI notes is "yours" when it holds most of the words of
 * one of your typed lines (at least two of them). Short shorthand like "ask mike re budget" still matches
 * "Ask Mike about the Q4 budget".
 */
export function mineMatcher(typed: string): (line: string) => boolean {
  const mine = typed
    .split('\n')
    .map((l) => l.replace(/^\s*([-*+]|\d+[.)]|\[[ xX]\])\s*/, '').trim())
    .map((l) => Array.from(new Set(words(l))))
    .filter((w) => w.length >= 2);
  return (line: string) => {
    const have = new Set(words(line));
    if (have.size < 2) return false;
    // Short typed lines must match whole; longer ones on most of their words.
    return mine.some((w) => w.filter((x) => have.has(x)).length >= (w.length <= 3 ? w.length : Math.ceil(w.length * 0.6)));
  };
}
