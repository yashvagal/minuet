'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useWorkspace } from '@/lib/workspace/store';
import { mineMatcher } from '@/lib/myLines';
import { TextSearch } from 'lucide-react';
import { FIND_IN_TRANSCRIPT_EVENT } from './TranscriptPanel';

/**
 * "Where did this come from?" for the notes: hovering a line of the notes shows a small button at its end, and
 * selecting some text shows one above the selection. Either opens the transcript at the line it most likely
 * came from (matched on the words, on this computer).
 */
export function NotesSourceFinder({ children, meetingId }: { children: ReactNode; meetingId?: string }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [allMyNotes] = useWorkspace('myNotes');
  const typed = meetingId ? (allMyNotes[meetingId] ?? '').trim() : '';
  const [mineCount, setMineCount] = useState(0);

  // Lines that came from what you typed in the meeting read darker than the AI's additions.
  useEffect(() => {
    const box = boxRef.current;
    if (!box || !typed) return;
    // CSS highlights color the text without touching the editor's DOM (the editor owns it).
    const registry = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights;
    const HighlightCtor = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
    if (!registry || !HighlightCtor) return;
    const isMine = mineMatcher(typed);
    let frame = 0;
    const mark = () => {
      const ranges: Range[] = [];
      box.querySelectorAll<HTMLElement>('.bn-block-content').forEach((block) => {
        if (!isMine(block.innerText)) return;
        const range = document.createRange();
        range.selectNodeContents(block);
        ranges.push(range);
      });
      registry.set('mn-mine', new HighlightCtor(...ranges));
      setMineCount(ranges.length);
    };
    mark();
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(mark);
    });
    observer.observe(box, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      registry.delete('mn-mine');
    };
  }, [typed]);
  const [hover, setHover] = useState<{ top: number; text: string } | null>(null);
  const [selection, setSelection] = useState<{ top: number; left: number; text: string } | null>(null);

  const find = useCallback((text: string) => {
    window.dispatchEvent(new CustomEvent(FIND_IN_TRANSCRIPT_EVENT, { detail: text }));
    setSelection(null);
  }, []);

  const onMouseMove = (event: React.MouseEvent) => {
    const box = boxRef.current;
    if (!box) return;
    const target = event.target as HTMLElement;
    if (target.closest('[data-source-button]')) return;
    const block = target.closest('.bn-block-content') as HTMLElement | null;
    const text = block?.innerText.trim() ?? '';
    if (!block || text.length < 12 || block.querySelector('h1,h2,h3')) {
      setHover(null);
      return;
    }
    const rect = block.getBoundingClientRect();
    const boxRect = box.getBoundingClientRect();
    setHover({ top: rect.top - boxRect.top + box.scrollTop + Math.min(rect.height, 28) / 2 - 13, text });
  };

  useEffect(() => {
    const onSelect = () => {
      const box = boxRef.current;
      const sel = window.getSelection();
      if (!box || !sel || sel.isCollapsed || !sel.rangeCount) {
        setSelection(null);
        return;
      }
      const range = sel.getRangeAt(0);
      if (!box.contains(range.commonAncestorContainer)) return;
      const text = sel.toString().trim();
      if (text.split(/\s+/).length < 3) {
        setSelection(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      const boxRect = box.getBoundingClientRect();
      setSelection({ top: rect.top - boxRect.top + box.scrollTop - 40, left: Math.max(8, rect.left - boxRect.left + rect.width / 2 - 80), text });
    };
    document.addEventListener('selectionchange', onSelect);
    return () => document.removeEventListener('selectionchange', onSelect);
  }, []);

  return (
    <div ref={boxRef} className={`relative ${mineCount > 0 ? 'mn-has-mine' : ''}`} onMouseMove={onMouseMove} onMouseLeave={() => setHover(null)}>
      {mineCount > 0 && (
        <p className="mb-3 pl-7 text-xs leading-relaxed text-gray-600">
          <span className="text-ink underline decoration-honey decoration-1 underline-offset-4">Underlined lines</span> come from your own notes; the rest was added from the transcript.
        </p>
      )}
      {children}
      {hover && !selection && (
        <button
          type="button"
          data-source-button
          onClick={() => find(hover.text)}
          style={{ top: hover.top }}
          className="absolute -right-6 md:-right-9 flex h-[26px] w-[26px] items-center justify-center rounded-md text-gray-500 hover:bg-sage hover:text-moss focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss"
          aria-label="Show where this came from in the transcript"
          title="Show in transcript"
        >
          <TextSearch className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
      {selection && (
        <button
          type="button"
          data-source-button
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => find(selection.text)}
          style={{ top: selection.top, left: selection.left }}
          className="absolute z-20 inline-flex h-8 items-center gap-1.5 rounded-full bg-ink px-3 text-[13px] font-medium text-paper shadow-[0_4px_14px_rgba(30,42,33,0.25)] hover:bg-moss focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss focus-visible:ring-offset-2"
        >
          <TextSearch className="h-3.5 w-3.5" aria-hidden="true" />
          Show in transcript
        </button>
      )}
    </div>
  );
}
