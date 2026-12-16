import { toast } from 'sonner';

/**
 * Where Minuet's messages go (Dec 16): a toast inside the app when Minuet is in front, a Windows or Mac notification
 * when it's hidden or minimized, never both. Each kind can be switched off in Settings > General > Notifications,
 * and one master switch covers them all.
 */
export type NotifyKind = 'meetings' | 'reminders' | 'updates' | 'agents';

export type NotifyPrefs = { all: boolean } & Record<NotifyKind, boolean>;

const KEY = 'minuet.notifyPrefs';
export const NOTIFY_PREFS_EVENT = 'minuet-notify-prefs';
const DEFAULTS: NotifyPrefs = { all: true, meetings: true, reminders: true, updates: true, agents: true };

export function notifyPrefs(): NotifyPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? { ...DEFAULTS, ...(JSON.parse(raw) as Partial<NotifyPrefs>) } : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

export function setNotifyPrefs(next: NotifyPrefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // without storage the defaults stay
  }
  window.dispatchEvent(new CustomEvent(NOTIFY_PREFS_EVENT));
}

export function notifyAllowed(kind: NotifyKind): boolean {
  const prefs = notifyPrefs();
  return prefs.all && prefs[kind];
}

async function minuetInFront(): Promise<boolean> {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    const win = getCurrentWindow();
    const [visible, minimized, focused] = await Promise.all([win.isVisible(), win.isMinimized(), win.isFocused()]);
    return visible && !minimized && focused;
  } catch {
    return typeof document === 'undefined' || document.hasFocus();
  }
}

async function systemNotification(title: string, body: string) {
  try {
    const notification = await import('@tauri-apps/plugin-notification');
    let granted = await notification.isPermissionGranted();
    if (!granted) granted = (await notification.requestPermission()) === 'granted';
    if (granted) notification.sendNotification({ title, body });
  } catch {
    // notifications are a nice-to-have
  }
}

/** Tells the user something in the one place that fits right now, if they want this kind of message. */
export async function notifyUser(
  kind: NotifyKind,
  message: { title: string; body: string; action?: { label: string; onClick: () => void }; duration?: number },
): Promise<void> {
  if (!notifyAllowed(kind)) return;
  if (await minuetInFront()) {
    toast(message.title, {
      description: message.body,
      duration: message.duration ?? 10_000,
      action: message.action,
    });
  } else {
    await systemNotification(message.title, message.body);
  }
}
