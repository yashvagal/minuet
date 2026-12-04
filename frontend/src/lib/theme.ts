'use client';

import { useEffect, useState } from 'react';

/** Light, dark (Minuet's colors inverted: ink and moss surfaces, paper text) or follow the system. */
export type ThemePref = 'system' | 'light' | 'dark';

const KEY = 'minuetTheme';
const EVENT = 'minuet-theme-change';

export function getThemePref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

function systemDark(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function resolvedTheme(pref: ThemePref = getThemePref()): 'light' | 'dark' {
  return pref === 'dark' || (pref === 'system' && systemDark()) ? 'dark' : 'light';
}

export function applyTheme(pref: ThemePref = getThemePref()) {
  const dark = resolvedTheme(pref) === 'dark';
  document.documentElement.classList.toggle('dark', dark);
  window.dispatchEvent(new CustomEvent(EVENT));
  // The native title bar follows too (Windows and macOS); null means follow the system.
  import('@tauri-apps/api/window')
    .then(({ getCurrentWindow }) => getCurrentWindow().setTheme(pref === 'system' ? null : pref))
    .catch(() => undefined);
}

export function setThemePref(pref: ThemePref) {
  try {
    localStorage.setItem(KEY, pref);
  } catch {
    /* the choice just won't be remembered */
  }
  applyTheme(pref);
}

/** Keeps the page in step with the system setting while "system" is chosen. Mount once near the root. */
export function useThemeSync() {
  useEffect(() => {
    applyTheme();
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => {
      if (getThemePref() === 'system') applyTheme('system');
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
}

/** 'light' or 'dark' as currently shown, for components with their own theme prop (the notes editor). */
export function useResolvedTheme(): 'light' | 'dark' {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  useEffect(() => {
    const read = () => setTheme(document.documentElement.classList.contains('dark') ? 'dark' : 'light');
    read();
    window.addEventListener(EVENT, read);
    return () => window.removeEventListener(EVENT, read);
  }, []);
  return theme;
}

/** Runs before first paint (inlined in the layout) so the page never flashes the wrong theme. */
export const THEME_BOOT_SCRIPT = `(function(){try{var p=localStorage.getItem('${KEY}');var d=p==='dark'||(p!=='light'&&window.matchMedia('(prefers-color-scheme: dark)').matches);if(d)document.documentElement.classList.add('dark');}catch(e){}})();`;
