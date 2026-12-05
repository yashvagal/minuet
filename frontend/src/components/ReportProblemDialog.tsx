'use client';

import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ChevronDown, Loader2 } from 'lucide-react';
import { toast } from 'sonner';

import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

interface ReportPreview {
  version: string;
  commit: string;
  os: string;
  os_version: string;
  arch: string;
  cpu: string;
  memory_gb: number;
  lines: string[];
  last_crash: string | null;
}

const OPEN_EVENT = 'minuet:report-problem';
const SUPPORT_EMAIL = 'support@studiko.app';

/** Opens the "Report a problem" window from anywhere. `prefill` lands in the description (for example an error message). */
export function openReportProblem(prefill?: string) {
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: { prefill } }));
}

function currentPage(): string {
  if (typeof window === 'undefined') return '';
  return window.location.pathname.replace(/\.html$/, '') || '/';
}

/** Mounted once in the layout. Shows what will be sent and sends nothing until the user presses Send. */
export function ReportProblemDialog() {
  const [open, setOpen] = useState(false);
  const [description, setDescription] = useState('');
  const [email, setEmail] = useState('');
  const [includeDetails, setIncludeDetails] = useState(true);
  const [preview, setPreview] = useState<ReportPreview | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const show = useCallback((prefill?: string) => {
    setDescription(prefill ? `${prefill}\n\n` : '');
    setError(null);
    setShowDetails(false);
    setOpen(true);
    invoke<ReportPreview>('problem_report_preview').then(setPreview).catch(() => setPreview(null));
    try {
      const saved = localStorage.getItem('minuet.reportEmail');
      if (saved) setEmail(saved);
    } catch {
      // Remembering the email is a convenience only.
    }
  }, []);

  useEffect(() => {
    const onOpen = (event: Event) => show((event as CustomEvent<{ prefill?: string }>).detail?.prefill);
    const onTray = () => show();
    window.addEventListener(OPEN_EVENT, onOpen);
    window.addEventListener('report-problem-from-tray', onTray);
    return () => {
      window.removeEventListener(OPEN_EVENT, onOpen);
      window.removeEventListener('report-problem-from-tray', onTray);
    };
  }, [show]);

  const mailtoHref = () => {
    const body = [description.trim(), '', preview ? `Minuet ${preview.version} (${preview.commit}) on ${preview.os_version || preview.os}` : ''].join('\n');
    return `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Minuet problem')}&body=${encodeURIComponent(body)}`;
  };

  const send = async () => {
    setSending(true);
    setError(null);
    try {
      const id = await invoke<string>('problem_report_send', {
        description,
        email: email.trim() || null,
        includeDetails,
        page: currentPage(),
      });
      try {
        if (email.trim()) localStorage.setItem('minuet.reportEmail', email.trim());
      } catch {
        // Ignore storage errors.
      }
      setOpen(false);
      toast.success('Thanks, your report was sent', {
        description: email.trim() ? `Report ${id}. We'll reply to ${email.trim()}.` : `Report ${id}. Quote it if you email us later.`,
      });
    } catch (e) {
      setError(String(e));
    } finally {
      setSending(false);
    }
  };

  const ready = description.trim().length >= 3 && !sending;

  return (
    <Dialog open={open} onOpenChange={(next) => !sending && setOpen(next)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogTitle className="font-display text-[20px] font-bold tracking-[-0.02em] text-ink">Report a problem</DialogTitle>
        <DialogDescription className="text-sm leading-6 text-gray-600">
          Tell us what went wrong. It goes to Minuet support, and nothing is sent until you press Send.
        </DialogDescription>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="report-description" className="text-sm font-medium text-ink">
              What happened?
            </label>
            <Textarea
              id="report-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={5}
              maxLength={4000}
              placeholder="For example: the notes stopped at 80% after a 1-hour call, and the app froze when I opened Settings."
              autoFocus
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="report-email" className="text-sm font-medium text-ink">
              Your email <span className="font-normal text-gray-500">(optional, if you'd like a reply)</span>
            </label>
            <Input id="report-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" />
          </div>

          <div className="rounded-xl border border-gray-200 bg-paper p-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-ink">Include app details</p>
                <p className="mt-0.5 text-sm leading-6 text-gray-600">
                  Version, computer type and recent error lines. No meeting content: emails, numbers and your name are removed.
                </p>
              </div>
              <Switch checked={includeDetails} onCheckedChange={setIncludeDetails} aria-label="Include app details" />
            </div>
            <button
              type="button"
              onClick={() => setShowDetails((v) => !v)}
              aria-expanded={showDetails}
              className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-moss hover:text-ink"
            >
              See exactly what's sent
              <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showDetails ? 'rotate-180' : ''}`} aria-hidden="true" />
            </button>
            {showDetails && (
              <pre className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap rounded-lg bg-white p-3 font-mono text-[11px] leading-relaxed text-gray-600">
                {preview
                  ? [
                      `Minuet ${preview.version} (${preview.commit})`,
                      `${preview.os_version || preview.os} ${preview.arch}`,
                      `Page: ${currentPage()}`,
                      ...(includeDetails
                        ? [
                            `${preview.cpu || 'Unknown processor'}, ${preview.memory_gb} GB memory`,
                            preview.last_crash ? `Last crash: ${preview.last_crash}` : 'No recent crash',
                            preview.lines.length ? `${preview.lines.length} recent warnings and errors:` : 'No recent warnings or errors',
                            ...preview.lines,
                          ]
                        : ['App details off: only the version, system and page are sent.']),
                    ].join('\n')
                  : 'Loading...'}
              </pre>
            )}
          </div>

          {error && (
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
              {error}{' '}
              <a href={mailtoHref()} className="font-semibold underline underline-offset-2">
                Email it instead
              </a>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setOpen(false)}
              disabled={sending}
              className="inline-flex h-10 items-center rounded-full border border-gray-300 bg-white px-4 text-sm font-medium text-ink hover:bg-gray-50 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void send()}
              disabled={!ready}
              className="inline-flex h-10 items-center gap-2 rounded-full bg-ink px-5 text-sm font-semibold text-paper hover:bg-moss disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss focus-visible:ring-offset-2"
            >
              {sending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              Send report
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
