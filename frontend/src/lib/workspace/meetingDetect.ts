/**
 * "Meeting detected": when another app starts using the microphone and no recording or meeting card is
 * showing, Minuet offers to take notes, so calls that aren't on the calendar aren't missed. Windows names the
 * app holding the mic by its exe; macOS 14.2+ by its bundle ID (us.zoom.xos); older macOS only says it's in use.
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
  safari: 'Safari',
  // macOS bundle IDs (us.zoom.xos, com.microsoft.teams2, com.tinyspeck.slackmacgap, com.google.Chrome.helper...)
  'company.thebrowser': 'Arc',
  edgemac: 'Edge',
  'com.apple.webkit': 'Safari',
  'net.whatsapp': 'WhatsApp',
  'cisco.webex': 'Webex',
  keepcoder: 'Telegram',
  whispersystems: 'Signal',
};

/** Apps that hold the mic without being a call (voice typing, recorders, Minuet's own helpers). */
const NOT_CALLS = new Set([
  'soundrecorder', 'voicerecorder', 'obs64', 'obs', 'audacity', 'minuet', 'llama-helper',
  // Screen and voice recorders (iTop Screen Recorder is IScrRec.exe).
  'iscrrec', 'bdcam', 'bandicam', 'camtasiastudio', 'camtasiarecorder', 'snagit32', 'snagiteditor', 'sharex', 'loom', 'screenrec', 'recorder',
]);
/** macOS system and recorder processes that use the mic without being a call (Siri, dictation, Voice Memos). */
const NOT_CALL_PARTS = ['corespeech', 'com.apple.siri', 'dictation', 'voicememos', 'com.apple.speech', 'obsproject', 'audacity', 'minuet', 'pid '];

const BROWSERS = new Set(['Chrome', 'Edge', 'Brave', 'Firefox', 'Arc', 'Opera', 'Safari']);

export function friendlyAppName(raw: string): string {
  const base = raw.toLowerCase().replace(/\.exe$/, '').replace(/^microsoft/, '').trim();
  if (FRIENDLY[base]) return FRIENDLY[base];
  // Longest key first, so "com.apple.webkit" wins over shorter keys it happens to contain.
  const hit = Object.keys(FRIENDLY)
    .sort((a, b) => b.length - a.length)
    .find((k) => base.includes(k));
  if (hit) return FRIENDLY[hit];
  // An unknown macOS bundle ID: its last part reads best (com.example.MeetPro -> MeetPro).
  if (/^[a-z0-9-]+(\.[a-z0-9-]+){2,}$/i.test(raw)) {
    const last = raw.split('.').filter((p) => !/^(helper|app|desktop|mac|macos|osx)$/i.test(p)).pop() || raw;
    return last.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return raw.replace(/\.exe$/i, '').replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).trim() || 'An app';
}

/** Apps Minuet knows are calls or meeting apps (browsers count: Meet and Zoom run in them). */
const KNOWN_CALL_APPS = new Set(Object.values(FRIENDLY));

/**
 * The call apps holding the mic, by friendly name, without ones the user muted or that aren't calls. Only apps
 * Minuet knows as call apps count, so a screen recorder or a game holding the mic doesn't pop a card; an app it
 * doesn't know counts only while a calendar meeting is on (allowUnknown).
 */
export function callApps(rawApps: string[], muted: string[], opts: { allowUnknown?: boolean } = {}): string[] {
  const mutedSet = new Set(muted.map((m) => m.toLowerCase()));
  const names = rawApps
    .filter((a) => !NOT_CALLS.has(a.toLowerCase().replace(/\.exe$/, '')))
    .filter((a) => !NOT_CALL_PARTS.some((part) => a.toLowerCase().includes(part)))
    .map(friendlyAppName)
    .filter((n) => opts.allowUnknown || KNOWN_CALL_APPS.has(n))
    .filter((n) => !mutedSet.has(n.toLowerCase()));
  return Array.from(new Set(names));
}

/**
 * Whether a call app holds the mic. Other apps that keep the mic open (another note taker such as Granola,
 * NVIDIA Broadcast, Krisp, voice typing) don't count: they would make a finished call look like it's still on.
 * Where the system lists no apps (older macOS), any other app using the mic counts.
 */
export function callAppHoldsMic(mic: { in_use: boolean; apps?: string[] }, muted: string[]): boolean {
  return mic.apps?.length ? callApps(mic.apps, muted).length > 0 : mic.in_use;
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
