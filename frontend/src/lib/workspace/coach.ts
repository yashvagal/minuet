import { invoke } from '@tauri-apps/api/core';

/** Measured from the transcript by the app (see report.rs). */
export type CoachStats = {
  my_talk_share: number | null;
  longest_monologue_secs: number;
  questions: number;
  interruptions: number;
  fillers_per_min: number;
};

export type CoachCheck = { label: string; value: string; ok: boolean; tip: string };

function seconds(s: number): string {
  if (s < 60) return `${Math.round(s)} s`;
  const m = Math.floor(s / 60);
  const rest = Math.round(s % 60);
  return rest ? `${m} min ${rest} s` : `${m} min`;
}

/** Each number against a simple target, with what to try when it's off. */
export function coachChecks(stats: CoachStats, nextSteps: number): CoachCheck[] {
  const share = stats.my_talk_share;
  const checks: CoachCheck[] = [];
  if (share !== null) {
    checks.push({
      label: 'Your share of the talking',
      value: `${Math.round(share * 100)}%`,
      ok: share >= 0.25 && share <= 0.6,
      tip: share > 0.6 ? 'Ask more and pause after questions so others fill the space.' : 'Speak up earlier: share a view before the call wraps.',
    });
  }
  checks.push({
    label: 'Longest time talking without a break',
    value: seconds(stats.longest_monologue_secs),
    ok: stats.longest_monologue_secs <= 120,
    tip: 'Stop after about a minute and check in: "Does that match what you see?"',
  });
  checks.push({
    label: 'Questions you asked',
    value: String(stats.questions),
    ok: stats.questions >= 3,
    tip: 'Plan three open questions before the call (what, how, why).',
  });
  checks.push({
    label: 'Times you cut in',
    value: String(stats.interruptions),
    ok: stats.interruptions <= 2,
    tip: 'Let a speaker finish and count one beat before you answer.',
  });
  if (share !== null && share > 0) {
    checks.push({
      label: 'Filler words per minute',
      value: stats.fillers_per_min.toFixed(1),
      ok: stats.fillers_per_min <= 4,
      tip: 'Swap "um" and "you know" for a short pause; it reads as confidence.',
    });
  }
  checks.push({
    label: 'Next steps with owners',
    value: String(nextSteps),
    ok: nextSteps > 0,
    tip: 'Save the last five minutes to agree on who does what by when.',
  });
  return checks;
}

export function scorecardMarkdown(checks: CoachCheck[]): string {
  const rows = checks.map((c) => `| ${c.label} | ${c.value} | ${c.ok ? 'Good' : 'Work on it'} |`);
  return ['| | | |', '| --- | --- | --- |', ...rows].join('\n');
}

export async function coachStats(meetingId: string): Promise<CoachStats | null> {
  try {
    return await invoke<CoachStats>('coach_meeting', { meetingId });
  } catch {
    return null;
  }
}

export const COACH_PROMPT = [
  'You are a supportive, candid communication coach for "Me" in this transcript.',
  'The measured scorecard above is correct; do not recount or contradict it.',
  'Write Markdown with exactly these sections:',
  '## How it went: 2-3 sentences on how I ran the conversation, tied to the scorecard.',
  '## Moments: two short quotes from my lines, one that worked and one to improve, each with one sentence on why.',
  '## Try next time: one concrete thing to practice on my next call, based on the weakest item in the scorecard.',
  'Keep it under 200 words. Quote exactly; never invent quotes.',
].join(' ');

export type WeekCoach = { meetings: number; share: number | null; monologue: number; questions: number; interruptions: number; fillers: number };

/** Averages over the meetings that have your speech in them. */
export function weekCoach(items: { coach: CoachStats; minutes: number }[]): WeekCoach | null {
  const rated = items.filter((m) => m.coach.my_talk_share !== null && m.minutes >= 5);
  if (!rated.length) return null;
  const avg = (f: (c: CoachStats) => number) => rated.reduce((sum, m) => sum + f(m.coach), 0) / rated.length;
  return {
    meetings: rated.length,
    share: avg((c) => c.my_talk_share ?? 0),
    monologue: avg((c) => c.longest_monologue_secs),
    questions: avg((c) => c.questions),
    interruptions: avg((c) => c.interruptions),
    fillers: avg((c) => c.fillers_per_min),
  };
}

/** The one thing to work on this week: the item furthest past its target. */
export function weekFocus(w: WeekCoach): string | null {
  const gaps: [number, string][] = [
    [w.share !== null ? (w.share - 0.6) / 0.6 : -1, 'Talk less, ask more: aim for under 60% of the talking.'],
    [(w.monologue - 120) / 120, 'Break up long stretches: check in after about a minute.'],
    [(3 - w.questions) / 3, 'Ask at least three open questions per call.'],
    [(w.interruptions - 2) / 2, 'Let people finish before you answer.'],
    [(w.fillers - 4) / 4, 'Trade filler words for a short pause.'],
  ];
  const worst = gaps.sort((a, b) => b[0] - a[0])[0];
  return worst && worst[0] > 0 ? worst[1] : null;
}
