'use client';

import { useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { useWorkspace } from '@/lib/workspace/store';

/**
 * Shows the small always-on-top recording timer while Minuet records and its own window isn't in front
 * (another app is, or Minuet is minimized or in the tray), and hides it otherwise.
 */
export function useMiniRecorder() {
  const { isRecording } = useRecordingState();
  const [enabled] = useWorkspace('miniRecorder');

  useEffect(() => {
    if (!isRecording || enabled === false) {
      void invoke('recorder_mini_hide').catch(() => undefined);
      return;
    }
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    let shown: boolean | null = null;

    const update = async () => {
      let inFront = typeof document !== 'undefined' && document.hasFocus() && !document.hidden;
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        const win = getCurrentWindow();
        const [focused, visible, minimized] = await Promise.all([win.isFocused(), win.isVisible(), win.isMinimized()]);
        inFront = focused && visible && !minimized;
      } catch {
        // outside Tauri: document focus is the best guess
      }
      if (cancelled) return;
      const want = !inFront;
      if (want === shown) return;
      shown = want;
      void invoke(want ? 'recorder_mini_show' : 'recorder_mini_hide').catch(() => undefined);
    };

    void update();
    import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) => getCurrentWindow().onFocusChanged(() => void update()))
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);
    // Minimizing or hiding to the tray doesn't always send a focus event.
    const timer = window.setInterval(() => void update(), 3000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      unlisten?.();
    };
  }, [isRecording, enabled]);
}
