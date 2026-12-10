/**
 * "Meeting detected": when another app starts using the microphone and no recording or meeting card is
 * showing, Minuet offers to take notes, so calls that aren't on the calendar aren't missed. Windows names the
 * app holding the mic; macOS only says the mic is in use.
 */

const FRIENDLY: Record<string, string> = {
  zoom: 'Zoom',
  'ms-teams': 'Teams',
  teams: 'Teams',
  msteams: 'Teams',
  slack: 'Slack',
  whatsapp: 'WhatsApp',
  discord: 'Discord',
  chrome: 'Chrome',
  msedge: 'Edge',
  brave: 'Brave',
  firefox: 'Firefox',
  arc: 'Arc',
  opera: 'Opera',
  webex: 'Webex',
  ciscocollabhost: 'Webex',
  webexmta: 'Webex',
  skype: 'Skype',
  facetime: 'FaceTime',
  telegram: 'Telegram',
  signal: 'Signal',
  gotomeeting: 'GoTo Meeting',
  ringcentral: 'RingCentral',
};

/** Apps that hold the mic without being a call (voice typing, recorders, Minuet's own helpers). */
const NOT_CALLS = new Set(['soundrecorder', 'voicerecorder', 'obs64', 'obs', 'audacity', 'minuet', 'llama-helper']);

const BROWSERS = new Set(['Chrome', 'Edge', 'Brave', 'Firefox', 'Arc', 'Opera']);

export function friendlyAppName(raw: string): string {
  const base = raw.toLowerCase().replace(/\.exe$/, '').replace(/^microsoft/, '').trim();
  if (FRIENDLY[base]) return FRIENDLY[base];
  const hit = Object.keys(FRIENDLY).find((k) => base.includes(k));
  if (hit) return FRIENDLY[hit];
  return raw.replace(/\.exe$/i, '').replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).trim() || 'An app';
}

/** The call apps holding the mic, by friendly name, without ones the user muted or that aren't calls. */
export function callApps(rawApps: string[], muted: string[]): string[] {
  const mutedSet = new Set(muted.map((m) => m.toLowerCase()));
  const names = rawApps
    .filter((a) => !NOT_CALLS.has(a.toLowerCase().replace(/\.exe$/, '')))
    .map(friendlyAppName)
    .filter((n) => !mutedSet.has(n.toLowerCase()));
  return Array.from(new Set(names));
}

export function detectedTitle(app: string | null): { title: string; meta: string } {
  if (!app) return { title: 'Meeting detected', meta: 'Another app is using your microphone.' };
  if (app === 'Slack') return { title: 'Huddle detected', meta: 'Slack is using your microphone.' };
  if (['WhatsApp', 'FaceTime', 'Signal', 'Telegram', 'Skype'].includes(app)) return { title: 'Call detected', meta: `${app} is using your microphone.` };
  if (BROWSERS.has(app)) return { title: 'Meeting detected', meta: `A call in ${app} is using your microphone.` };
  return { title: 'Meeting detected', meta: `${app} is using your microphone.` };
}

/**
 * A calendar meeting this call probably belongs to: one that started up to 15 minutes ago (or starts in the
 * next 5) and hasn't ended.
 */
export function relatedEvent<T extends { start: string; end: string }>(events: T[], now: number): T | null {
  let best: T | null = null;
  let bestGap = Infinity;
  for (const e of events) {
    const start = new Date(e.start).getTime();
    const end = new Date(e.end).getTime();
    if (!Number.isFinite(start) || end <= now) continue;
    const gap = now - start;
    if (gap > 15 * 60_000 || gap < -5 * 60_000) continue;
    if (Math.abs(gap) < bestGap) {
      best = e;
      bestGap = Math.abs(gap);
    }
  }
  return best;
}
