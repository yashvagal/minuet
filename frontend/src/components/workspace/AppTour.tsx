'use client';

import React, { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, X } from 'lucide-react';
import { loadWorkspace, readWorkspace, useWorkspace } from '@/lib/workspace/store';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { dictationKeys } from '@/lib/platform';

/** Start the tour from anywhere (Settings > General has a button). */
export function startTour() {
  window.dispatchEvent(new Event('minuet:start-tour'));
}

type Step = {
  /** data-tour value of the element to point at; steps without one sit in the middle of the screen. */
  target?: string;
  title: string;
  body: React.ReactNode;
};

const Key = ({ children }: { children: React.ReactNode }) => (
  <kbd className="rounded border border-gray-200 bg-paper px-1.5 py-0.5 font-mono text-[11px] text-ink">{children}</kbd>
);

const Keys = ({ keys }: { keys: string[] }) => (
  <>
    {keys.map((k, i) => (
      <React.Fragment key={k}>
        {i > 0 && ' + '}
        <Key>{k}</Key>
      </React.Fragment>
    ))}
  </>
);

const STEPS: Step[] = [
  {
    title: 'Welcome to Minuet',
    body: 'A quick tour of where everything lives. It takes about a minute, and you can replay it from Settings > General.',
  },
  {
    target: 'record',
    title: 'Record a meeting',
    body: 'Click Start recording when a call begins. Minuet hears your microphone and your computer audio, transcribes on this computer, and labels each line Me or Them.',
  },
  {
    title: 'While it records',
    body: (
      <>
        Jot shorthand in <b>My notes</b> next to the live transcript. Tap <b>Snapshot</b> to capture your screen (Minuet hides for a
        moment). When you stop, Minuet writes the summary and turns your notes into full ones.
      </>
    ),
  },
  {
    target: 'meetings',
    title: 'Your meetings',
    body: 'Every meeting lands here with its transcript, summary and action items. Open one, then use Ask Minuet in the corner for follow-ups, drafts and sharing.',
  },
  {
    target: 'search',
    title: 'Search everything',
    body: 'Search finds words in any transcript, so you can jump straight to the moment something was said.',
  },
  {
    target: 'nav-/calendar',
    title: 'Coming up',
    body: 'Connect Google Calendar, Outlook or iCloud in Settings > Calendar. A card pops up a minute before each meeting with Join and take notes, and your notes are named after it.',
  },
  {
    target: 'nav-/ask',
    title: 'Ask Minuet',
    body: (
      <>
        Ask questions across all your meetings, like &quot;what did I promise this week?&quot; Type <Key>/</Key> for ready-made
        recipes such as /prep, /tldr and /follow-up.
      </>
    ),
  },
  {
    target: 'nav-/promises',
    title: 'Promises',
    body: 'Everything you and others said you would do, with due dates. Minuet reminds you at 9 AM when yours are due, shows what is open on the card before you meet someone, and drafts a follow-up when something slips.',
  },
  {
    target: 'nav-/agents',
    title: 'Agents',
    body: 'Agents run after each meeting: they tidy your notes, track action items and draft follow-ups. Turn more on here, like the pre-meeting brief or weekly digest.',
  },
  {
    target: 'nav-/people',
    title: 'People and folders',
    body: 'People groups meetings by who was there and their company. Folders keep a project or client together.',
  },
  {
    title: 'Dictate anywhere',
    body: (
      <>
        Hold <Keys keys={dictationKeys().hold} /> in any app and speak; Minuet types it in, cleaned up. Select text and hold{' '}
        <Keys keys={dictationKeys().edit} /> to rewrite it by voice. Settings &gt; Dictation has your dictionary,
        snippets and tone per app.
      </>
    ),
  },
  {
    target: 'trash',
    title: 'Recently deleted',
    body: 'Deleted meetings wait here for 30 days, so a slip is easy to undo.',
  },
  {
    target: 'settings',
    title: 'Privacy and settings',
    body: 'Everything stays on this computer and is encrypted. In Settings > Privacy you can lock Minuet with Windows Hello or Touch ID, choose local or cloud AI, and see the activity log.',
  },
  {
    title: "You're set",
    body: 'Start your first recording whenever you are ready. Replay this tour any time from Settings > General.',
  },
];

type Box = { top: number; left: number; width: number; height: number };

function findBox(target?: string): Box | null {
  if (!target) return null;
  const el = document.querySelector<HTMLElement>(`[data-tour="${target}"]`);
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  el.scrollIntoView({ block: 'nearest' });
  const pad = 6;
  return { top: rect.top - pad, left: rect.left - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 };
}

/** A short guided tour of Minuet: shown once after setup, and again whenever startTour() is called. */
export function AppTour() {
  const [seen, setSeen] = useWorkspace('tourSeen');
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const [box, setBox] = useState<Box | null>(null);

  const { isRecording } = useRecordingState();
  useEffect(() => {
    const start = () => {
      setIndex(0);
      setOpen(true);
    };
    window.addEventListener('minuet:start-tour', start);
    return () => window.removeEventListener('minuet:start-tour', start);
  }, []);

  // First run: right after setup and the calendar screen, never during a recording.
  const [calendarSeen] = useWorkspace('calendarPromptSeen');
  useEffect(() => {
    if (!calendarSeen || seen || open || isRecording) return;
    const timer = setTimeout(() => {
      loadWorkspace().then(() => {
        if (!readWorkspace('tourSeen') && readWorkspace('calendarPromptSeen')) setOpen(true);
      });
    }, 1200);
    return () => clearTimeout(timer);
  }, [calendarSeen, seen, open, isRecording]);

  const step = STEPS[index];
  const measure = useCallback(() => setBox(findBox(step?.target)), [step]);
  useLayoutEffect(() => {
    if (!open) return;
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open, measure]);

  const close = useCallback(() => {
    setOpen(false);
    if (!seen) void setSeen(true);
  }, [seen, setSeen]);
  const next = useCallback(() => (index < STEPS.length - 1 ? setIndex(index + 1) : close()), [index, close]);
  const back = useCallback(() => setIndex((i) => Math.max(0, i - 1)), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowRight' || e.key === 'Enter') next();
      if (e.key === 'ArrowLeft') back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close, next, back]);

  if (!open || !step) return null;

  const cardWidth = 340;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  let cardStyle: React.CSSProperties;
  if (box) {
    const right = box.left + box.width + 16;
    const fitsRight = right + cardWidth < vw - 16;
    const left = fitsRight ? right : Math.max(16, Math.min(box.left, vw - cardWidth - 16));
    // Targets in the lower half get the card lined up with their bottom edge so it never runs off screen.
    if (box.top > vh / 2) {
      const bottom = fitsRight ? Math.max(16, vh - (box.top + box.height)) : vh - box.top + 12;
      cardStyle = { bottom, left, width: cardWidth };
    } else {
      cardStyle = { top: fitsRight ? Math.max(16, box.top) : box.top + box.height + 12, left, width: cardWidth };
    }
  } else {
    cardStyle = { top: '50%', left: '50%', width: 380, transform: 'translate(-50%, -50%)' };
  }

  return (
    <div className="fixed inset-0 z-[90]" role="dialog" aria-modal="true" aria-labelledby="minuet-tour-title">
      {box ? (
        <div
          className="pointer-events-none fixed rounded-xl ring-2 ring-honey transition-all duration-200 motion-reduce:transition-none"
          style={{ top: box.top, left: box.left, width: box.width, height: box.height, boxShadow: '0 0 0 9999px rgba(30, 42, 33, 0.55)' }}
        />
      ) : (
        <div className="fixed inset-0 bg-ink/55" />
      )}
      <div className="fixed inset-0" onClick={(e) => e.stopPropagation()} />
      <div className="fixed rounded-2xl border border-gray-200 bg-white p-5 shadow-[0_12px_40px_rgba(30,42,33,0.25)]" style={cardStyle}>
        <div className="mb-2 flex items-center justify-between">
          <span className="mn-label">
            {index + 1} of {STEPS.length}
          </span>
          <button onClick={close} className="rounded-full p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700" aria-label="Close the tour">
            <X className="h-4 w-4" />
          </button>
        </div>
        <h2 id="minuet-tour-title" className="font-display text-xl font-bold tracking-[-0.02em] text-ink">
          {step.title}
        </h2>
        <div className="mt-2 text-sm leading-relaxed text-gray-700">{step.body}</div>
        <div className="mt-5 flex items-center justify-between">
          <button onClick={close} className="text-sm text-gray-500 hover:text-gray-800">
            {index === STEPS.length - 1 ? '' : 'Skip tour'}
          </button>
          <div className="flex items-center gap-2">
            {index > 0 && (
              <button onClick={back} className="inline-flex items-center gap-1 rounded-full border border-gray-200 px-3 py-1.5 text-sm hover:border-gray-300">
                <ArrowLeft className="h-3.5 w-3.5" /> Back
              </button>
            )}
            <button
              onClick={next}
              autoFocus
              className="inline-flex items-center gap-1 rounded-full bg-ink px-4 py-1.5 text-sm font-medium text-paper hover:bg-moss focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss focus-visible:ring-offset-2"
            >
              {index === STEPS.length - 1 ? 'Get started' : 'Next'} {index < STEPS.length - 1 && <ArrowRight className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>
        <div className="mt-4 flex gap-1" aria-hidden="true">
          {STEPS.map((_, i) => (
            <span key={i} className={`h-1 flex-1 rounded-full ${i <= index ? 'bg-moss' : 'bg-gray-200'}`} />
          ))}
        </div>
      </div>
    </div>
  );
}
