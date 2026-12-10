/**
 * When an update stops being optional. A new version is offered loudly first; Minuet only blocks the app when the
 * release says it's required (latest.json "required": true, or "minimum_version" above this version), or after the
 * update has been ready and ignored for GRACE_MS. Never during a recording: the caller waits for it to stop.
 */
export const GRACE_MS = 48 * 60 * 60 * 1000;

function parts(version: string): number[] {
  return version
    .replace(/^v/i, '')
    .split(/[.+-]/)
    .slice(0, 3)
    .map((p) => Number.parseInt(p, 10) || 0);
}

/** True when a is a higher version than b (major.minor.patch). */
export function isNewer(a: string, b: string): boolean {
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < 3; i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

export type UpdateRule = {
  /** Block the app now. */
  block: boolean;
  /** Why it's required: the release says so, or it waited too long. */
  reason: 'required' | 'waited' | null;
  /** When it will become required, for the banner ("Required from Fri 3 PM"). */
  requiredAt: number | null;
};

export function updateRule(opts: {
  current: string;
  ready: string | null;
  raw?: Record<string, unknown> | null;
  firstSeenAt: number | null;
  now: number;
}): UpdateRule {
  const { current, ready, raw, firstSeenAt, now } = opts;
  if (!ready || !isNewer(ready, current)) return { block: false, reason: null, requiredAt: null };
  const minimum = typeof raw?.minimum_version === 'string' ? raw.minimum_version : null;
  if (raw?.required === true || (minimum && isNewer(minimum, current))) return { block: true, reason: 'required', requiredAt: now };
  const since = firstSeenAt ?? now;
  const requiredAt = since + GRACE_MS;
  return { block: now >= requiredAt, reason: now >= requiredAt ? 'waited' : null, requiredAt };
}

const SEEN_KEY = 'minuetUpdateFirstSeen';

/**
 * When an update was first ready on this computer. Kept across restarts and across newer releases while the user is
 * still on an old version, so frequent releases can't keep pushing the deadline back.
 */
export function firstSeen(version: string, current: string, now = Date.now()): number {
  try {
    const saved = JSON.parse(localStorage.getItem(SEEN_KEY) || 'null') as { version: string; at: number } | null;
    if (saved && typeof saved.at === 'number' && isNewer(saved.version, current)) {
      if (saved.version !== version) localStorage.setItem(SEEN_KEY, JSON.stringify({ version, at: saved.at }));
      return saved.at;
    }
    localStorage.setItem(SEEN_KEY, JSON.stringify({ version, at: now }));
  } catch {
    // Without storage the grace period starts again on each launch, which only ever delays the block.
  }
  return now;
}
