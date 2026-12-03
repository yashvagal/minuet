// Small differences in wording between the Windows and Mac apps. Read at render time: during the static export
// there is no navigator, so the Windows wording is the default.

export function isMac(): boolean {
  return typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent);
}

/** What confirms it's you for the app lock. */
export function lockName(): string {
  return isMac() ? 'Touch ID' : 'Windows Hello';
}

/** How the lock asks, in a few words. */
export function lockMethods(): string {
  return isMac() ? 'Touch ID or your Mac password' : 'your PIN, face or fingerprint';
}

/** Where the encryption key and the activity-log marker live. */
export function keyStoreName(): string {
  return isMac() ? 'your Mac Keychain' : 'Windows Credential Manager';
}

/** Dictation shortcuts as shown in the tour and About (the real ones are in Settings > Dictation). */
export function dictationKeys(): { hold: string[]; edit: string[] } {
  return isMac() ? { hold: ['Option', 'Space'], edit: ['Option', 'Shift', 'Space'] } : { hold: ['Ctrl', 'Space'], edit: ['Ctrl', 'Shift', 'Space'] };
}
