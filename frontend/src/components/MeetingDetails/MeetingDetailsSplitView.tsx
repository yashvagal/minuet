'use client';

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
// The notes take the main space on the left; the transcript sits in a narrower pane on the right.
const STORAGE_KEY = 'minuet.meetingDetails.transcriptRightRatio';
const DEFAULT_RATIO = 0.3;
const MIN_RATIO = 0.22;
const MAX_RATIO = 0.45;

/** Below this much room the notes and transcript share one pane with tabs: half and quarter snaps, thirds. */
const SPLIT_MIN_WIDTH = 900;

function readStoredRatio(): number {
  if (typeof window === 'undefined') return DEFAULT_RATIO;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const n = raw == null ? NaN : Number(raw);
    return Number.isFinite(n) && n >= MIN_RATIO && n <= MAX_RATIO ? n : DEFAULT_RATIO;
  } catch {
    return DEFAULT_RATIO;
  }
}

function writeStoredRatio(value: number): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(value));
  } catch {
    // Layout persistence is optional.
  }
}

export type MeetingDetailsTab = 'transcript' | 'summary' | 'screens';

interface MeetingDetailsSplitViewProps {
  /** Title and toolbar, across the full width above both panes. */
  header?: ReactNode;
  transcript: ReactNode;
  summary: ReactNode;
  /** Screens caught during the meeting; a third tab when the window is narrow. */
  screens?: ReactNode;
  screensCount?: number;
  activeTab: MeetingDetailsTab;
  onTabChange: (tab: MeetingDetailsTab) => void;
}

export function MeetingDetailsSplitView({
  header,
  transcript,
  summary,
  screens,
  screensCount = 0,
  activeTab,
  onTabChange,
}: MeetingDetailsSplitViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [ratio, setRatio] = useState(DEFAULT_RATIO);
  const [isDesktop, setIsDesktop] = useState(true);
  const dragging = useRef(false);
  const clampRatio = (value: number) => Math.min(MAX_RATIO, Math.max(MIN_RATIO, value));

  useEffect(() => {
    setRatio(readStoredRatio());
  }, []);

  // Goes by the room the meeting actually has (window minus sidebar), not the screen size, so a half-screen snap
  // gets tabs instead of a transcript squeezed to a few words a line.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => setIsDesktop(el.clientWidth >= SPLIT_MIN_WIDTH);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // The Screens tab only exists in tabs mode; going wide shows the notes again.
  useEffect(() => {
    if (isDesktop && activeTab === 'screens') onTabChange('summary');
  }, [isDesktop, activeTab, onTabChange]);

  const onPointerDown = useCallback((event: React.PointerEvent) => {
    event.preventDefault();
    dragging.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
  }, []);

  const onPointerMove = useCallback((event: React.PointerEvent) => {
    if (!dragging.current || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    setRatio(clampRatio((rect.right - event.clientX) / rect.width));
  }, []);

  const onPointerUp = useCallback(() => {
    if (!dragging.current) return;
    dragging.current = false;
    setRatio((current) => {
      writeStoredRatio(current);
      return current;
    });
  }, []);

  const onSeparatorKeyDown = useCallback((event: React.KeyboardEvent) => {
    const current = ratio;
    const next =
      event.key === 'ArrowLeft' ? clampRatio(current + 0.05) :
      event.key === 'ArrowRight' ? clampRatio(current - 0.05) :
      event.key === 'Home' ? MAX_RATIO :
      event.key === 'End' ? MIN_RATIO :
      null;
    if (next === null) return;
    event.preventDefault();
    setRatio(next);
    writeStoredRatio(next);
  }, [ratio]);

  const transcriptPanelProps = isDesktop
    ? { role: 'region' as const, 'aria-label': 'Transcript', tabIndex: -1 }
    : {};
  const summaryPanelProps = isDesktop
    ? { role: 'region' as const, 'aria-label': 'Notes', tabIndex: -1 }
    : {};

  const tabs: Array<{ value: MeetingDetailsTab; label: string; count?: number }> = [
    { value: 'summary', label: 'Notes' },
    { value: 'transcript', label: 'Transcript' },
    ...(screens && screensCount > 0 ? [{ value: 'screens' as const, label: 'Screens', count: screensCount }] : []),
  ];

  return (
    <div ref={rootRef} className="flex flex-1 min-h-0 min-w-0 flex-col overflow-hidden">
      {header}
      <Tabs
        value={activeTab}
        onValueChange={(value) => onTabChange(value as MeetingDetailsTab)}
        className="flex flex-1 min-h-0 min-w-0 flex-col overflow-hidden"
      >
        {!isDesktop && (
          <div className="shrink-0 border-b border-gray-200 bg-white px-5 dark:bg-paper md:px-8">
            <TabsList className="h-auto gap-6 rounded-none bg-transparent p-0">
              {tabs.map((tab) => (
                <TabsTrigger
                  key={tab.value}
                  value={tab.value}
                  className="relative rounded-none border-0 border-b-2 border-transparent bg-transparent px-0 py-2.5 text-sm font-medium text-gray-600 shadow-none hover:text-ink data-[state=active]:border-moss data-[state=active]:bg-transparent data-[state=active]:text-ink data-[state=active]:shadow-none short:py-1.5"
                >
                  {tab.label}
                  {tab.count !== undefined && (
                    <span className="ml-1.5 rounded-full bg-sage px-1.5 text-xs text-moss">{tab.count}</span>
                  )}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
        )}
        <div
          ref={containerRef}
          className={`flex flex-1 min-h-0 min-w-0 ${isDesktop ? 'flex-row' : 'flex-col'}`}
          style={{ '--transcript-pane-width': `${ratio * 100}%` } as CSSProperties}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <TabsContent
            value="summary"
            forceMount
            className={`mt-0 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden ${isDesktop ? 'data-[state=inactive]:flex' : 'data-[state=inactive]:hidden'}`}
            {...summaryPanelProps}
          >
            {summary}
          </TabsContent>
          {isDesktop && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-valuenow={Math.round(ratio * 100)}
              aria-valuemin={Math.round(MIN_RATIO * 100)}
              aria-valuemax={Math.round(MAX_RATIO * 100)}
              aria-valuetext={`Transcript panel ${Math.round(ratio * 100)} percent`}
              aria-label="Resize notes and transcript"
              tabIndex={0}
              className="group relative z-10 flex w-2 flex-shrink-0 cursor-col-resize items-stretch justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss focus-visible:ring-inset"
              onPointerDown={onPointerDown}
              onKeyDown={onSeparatorKeyDown}
            >
              <div className="h-full w-px bg-gray-200 transition-[width,background-color] duration-150 ease-out group-hover:w-1 group-hover:bg-moss/60 group-active:w-1 group-active:bg-moss" />
            </div>
          )}
          <TabsContent
            value="transcript"
            forceMount
            className={`mt-0 flex min-h-0 min-w-0 flex-col overflow-hidden ${isDesktop ? 'w-[var(--transcript-pane-width)] flex-none data-[state=inactive]:flex' : 'flex-1 data-[state=inactive]:hidden'}`}
            {...transcriptPanelProps}
          >
            {transcript}
          </TabsContent>
          {screens && !isDesktop && (
            <TabsContent value="screens" className="mt-0 min-h-0 flex-1 overflow-y-auto px-5 py-4 md:px-8">
              {screens}
            </TabsContent>
          )}
        </div>
      </Tabs>
    </div>
  );
}
