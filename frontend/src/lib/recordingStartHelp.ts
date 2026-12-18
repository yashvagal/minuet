/**
 * Turns the error from a failed recording start into a plain reason and the fixes that can solve it. The
 * reason Minuet got is always kept (and goes into a problem report), so a cause this list doesn't know about
 * is still visible instead of a generic "check your audio device settings".
 */

export type StartFix =
  | 'license'
  | 'micPrivacy'
  | 'micChoice'
  | 'systemAudioPrivacy'
  | 'speechModel'
  | 'restart'
  | 'retry'
  | 'report';

export type StartHelp = {
  title: string;
  message: string;
  /** What Minuet actually got, for the details line and the problem report. */
  reason: string;
  /** False when the message already says everything the reason does. */
  showReason: boolean;
  fixes: StartFix[];
};

const PREFIX = /^(failed to start recording|recording failed)\s*:\s*/i;

export function cleanReason(raw: string): string {
  return raw.trim().replace(PREFIX, '').trim() || raw.trim();
}

export function startHelp(raw: string, mac: boolean): StartHelp {
  const reason = cleanReason(raw);
  const text = reason.toLowerCase();

  if (text.includes('free trial has ended') || text.includes('license')) {
    return {
      title: 'Your free trial has ended',
      message: 'Add your license key in Settings > General to keep recording. Your meetings are all still here.',
      reason,
      showReason: false,
      fixes: ['license', 'report'],
    };
  }
  if (text.includes('transcription_runtime') || text.includes('speech recognition') || text.includes('parakeet') || text.includes('whisper') || text.includes('transcription model')) {
    return {
      title: "The speech model didn't load",
      message: 'Open Settings > Transcription and download the model again. If that doesn\'t help, quit Minuet completely and reopen it.',
      reason,
      showReason: true,
      fixes: ['speechModel', 'restart', 'report'],
    };
  }
  if (text.includes('permission') || text.includes('not authorized') || text.includes('denied')) {
    return {
      title: 'Minuet needs microphone access',
      message: mac
        ? 'Turn on Minuet in System Settings > Privacy & Security > Microphone, then quit Minuet and reopen it.'
        : 'Turn on microphone access for desktop apps in Windows Settings > Privacy > Microphone, then try again.',
      reason,
      showReason: true,
      fixes: ['micPrivacy', 'restart', 'report'],
    };
  }
  if (text.includes('microphone') || text.includes(' mic') || text.includes('input')) {
    return {
      title: "The microphone wouldn't start",
      message: 'Another app may be holding it, or a Bluetooth headset is in call mode. Pick another microphone (the built-in one works best), or unplug and reconnect the headset, then try again.',
      reason,
      showReason: true,
      fixes: ['micChoice', 'micPrivacy', 'retry', 'report'],
    };
  }
  if (text.includes('system audio') || text.includes('speaker') || text.includes('output') || text.includes('process tap') || text.includes('core audio') || text.includes('audio streams could be created')) {
    return {
      title: "Minuet couldn't hear your computer's sound",
      message: mac
        ? "Allow Minuet in System Settings > Privacy & Security > Screen & System Audio Recording, then quit Minuet and reopen it."
        : 'Check that a speaker or headset is selected in Windows sound settings, then try again.',
      reason,
      showReason: true,
      fixes: mac ? ['systemAudioPrivacy', 'restart', 'report'] : ['micChoice', 'retry', 'report'],
    };
  }
  if (text.includes('timed out')) {
    return {
      title: 'Recording took too long to start',
      message: 'Your computer may be busy. Try again; if it keeps happening, quit Minuet completely and reopen it.',
      reason,
      showReason: true,
      fixes: ['retry', 'restart', 'report'],
    };
  }
  return {
    title: "Recording didn't start",
    message: 'Try again. If it keeps failing, quit Minuet completely and reopen it, or send us a report so we can see what happened.',
    reason,
    showReason: true,
    fixes: ['retry', 'restart', 'report'],
  };
}
