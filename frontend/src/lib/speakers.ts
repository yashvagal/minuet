// How a transcript line's speaker is shown. Stored values: "mic" (you), "system" (the call), "system:N" (a voice
// on the call told apart by speaker names, not named yet), or a person's name.

export function isUnnamedVoice(raw: string | null | undefined): boolean {
  return !!raw && /^system:\d{1,2}$/.test(raw);
}

/** Distinct unnamed voices in a set of lines, in order of first appearance. */
export function unnamedVoices(speakers: (string | null | undefined)[]): string[] {
  const seen: string[] = [];
  for (const s of speakers) if (isUnnamedVoice(s) && !seen.includes(s as string)) seen.push(s as string);
  return seen;
}

/**
 * "Me", "Them", "Speaker 2" or the person's name. With only one voice on the call, it's simply "Them".
 * Returns null for lines without a speaker (meetings from before labels existed).
 */
export function speakerDisplay(raw: string | null | undefined, voiceCount = 2): string | null {
  const name = raw?.trim();
  if (!name) return null;
  if (name === 'mic') return 'Me';
  if (name === 'system') return 'Them';
  if (isUnnamedVoice(name)) return voiceCount <= 1 ? 'Them' : `Speaker ${name.slice('system:'.length)}`;
  return name;
}

/** Most voices the app tells apart in one recording (matches the Rust side). */
export const MAX_VOICES = 8;
