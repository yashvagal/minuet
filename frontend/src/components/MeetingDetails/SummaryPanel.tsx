"use client";

import { NotesSourceFinder } from './NotesSourceFinder';
import { ShareLinkButton } from './ShareLinkButton';
import { AskBar } from './AskBar';
import { KeepRecordingBanner } from '@/components/KeepRecordingBanner';
import { MeetingRecorderButton, RewriteNotesPrompt } from './MeetingRecorder';
import { MeetingMetaLine } from './MeetingMetaLine';
import { MeetingSummary, Summary, Transcript } from '@/types';
import { BlockNoteSummaryView, BlockNoteSummaryViewRef } from '@/components/AISummary/BlockNoteSummaryView';
import { EmptyStateSummary } from '@/components/EmptyStateSummary';
import { ModelConfig } from '@/components/ModelSettingsModal';
import { SummaryGeneratorButtonGroup } from './SummaryGeneratorButtonGroup';
import { SummaryUpdaterButtonGroup } from './SummaryUpdaterButtonGroup';
import Analytics from '@/lib/analytics';
import { useEffect, useRef, useState, RefObject, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Languages, ChevronDown, MoreHorizontal } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ContextButton } from './ContextButton';
import { Button } from '@/components/ui/button';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { LanguagePickerPopover } from '@/components/LanguagePickerPopover';
import { useRecentLanguages } from '@/hooks/useRecentLanguages';
import { labelForCode } from '@/lib/summary-languages';
import {
  readMeetingSummaryLanguage,
  saveMeetingSummaryLanguage,
  SummaryLanguageStorage,
} from '@/lib/summary-language-preferences';
import { hasVisibleSummaryContent } from '@/lib/summary-content';
import { SummaryRunLine } from './SummaryRunLine';
import { SummaryProgress } from './SummaryProgress';

interface SummaryPanelProps {
  meeting: {
    id: string;
    title: string;
    created_at: string;
  };
  meetingTitle: string;
  isSummaryDirty: boolean;
  summaryRef: RefObject<BlockNoteSummaryViewRef | null>;
  isSaving: boolean;
  onSaveAll: () => Promise<void>;
  onCopySummary: () => Promise<void>;
  aiSummary: MeetingSummary | null;
  summaryStatus: 'idle' | 'processing' | 'summarizing' | 'regenerating' | 'completed' | 'error';
  transcripts: Transcript[];
  modelConfig: ModelConfig;
  setModelConfig: (config: ModelConfig | ((prev: ModelConfig) => ModelConfig)) => void;
  onSaveModelConfig: (config?: ModelConfig) => Promise<void>;
  onGenerateSummary: (customPrompt: string) => Promise<void>;
  onStopGeneration: () => void;
  customPrompt: string;
  onSaveSummary: (summary: MeetingSummary) => Promise<void>;
  onSummaryChange: (summary: Summary) => void;
  onDirtyChange: (isDirty: boolean) => void;
  summaryError: string | null;
  onRegenerateSummary: () => Promise<void>;
  getSummaryStatusMessage: (status: 'idle' | 'processing' | 'summarizing' | 'regenerating' | 'completed' | 'error') => string;
  availableTemplates: Array<{ id: string, name: string, description: string }>;
  selectedTemplate: string;
  onTemplateSelect: (templateId: string, templateName: string) => void;
  isModelConfigLoading?: boolean;
  onOpenModelSettings?: (openFn: () => void) => void;
  /** Extra toolbar actions, such as the Ask Minuet button. */
  extraActions?: ReactNode;
  /** 'header' renders only the title and toolbar, 'body' only the notes; the meeting page puts the header above
   * both panes so the transcript sits beside the notes, not beside the title. */
  part?: 'header' | 'body' | 'all';
  onPromptChange?: (value: string) => void;
  /** More-menu items from elsewhere on the page (copy transcript, open the recording folder). */
  moreItems?: Array<{ label: string; onSelect: () => void; disabled?: boolean }>;
  /** Strip of screens caught during the meeting, shown under the title. */
  screensSlot?: ReactNode;
}

export function SummaryPanel({
  meeting,
  meetingTitle,
  isSummaryDirty,
  summaryRef,
  isSaving,
  onSaveAll,
  onCopySummary,
  aiSummary,
  summaryStatus,
  transcripts,
  modelConfig,
  setModelConfig,
  onSaveModelConfig,
  onGenerateSummary,
  onStopGeneration,
  customPrompt,
  onSaveSummary,
  onSummaryChange,
  onDirtyChange,
  summaryError,
  onRegenerateSummary,
  getSummaryStatusMessage,
  availableTemplates,
  selectedTemplate,
  onTemplateSelect,
  isModelConfigLoading = false,
  onOpenModelSettings,
  extraActions,
  part = 'all',
  onPromptChange,
  moreItems = [],
  screensSlot,
}: SummaryPanelProps) {
  const [summaryLang, setSummaryLang] = useState<string | null>(null);
  const [summaryLangStorage, setSummaryLangStorage] = useState<SummaryLanguageStorage>('metadata');
  const [langPickerOpen, setLangPickerOpen] = useState(false);
  const languageLoadVersionRef = useRef(0);
  const activeMeetingIdRef = useRef(meeting.id);
  const languageSaveVersionRef = useRef(0);
  const languageSaveLoopRunningRef = useRef(false);
  const latestLanguageSaveRequestRef = useRef<{
    version: number;
    meetingId: string;
    language: string | null;
    rollback: {
      language: string | null;
      storage: SummaryLanguageStorage;
    };
  } | null>(null);
  activeMeetingIdRef.current = meeting.id;
  const { addRecent } = useRecentLanguages();

  const effectiveLangLabel = summaryLang ? labelForCode(summaryLang) : 'Auto';
  const isLocalFallbackLanguage = summaryLangStorage === 'local_fallback';
  const autoSubtitle = isLocalFallbackLanguage
    ? 'Saved on this device for folderless meetings'
    : 'Uses dominant transcript language';

  useEffect(() => {
    let cancelled = false;
    const loadVersion = languageLoadVersionRef.current + 1;
    languageLoadVersionRef.current = loadVersion;

    const loadSummaryLanguage = async () => {
      try {
        const stored = await readMeetingSummaryLanguage(meeting.id);
        if (!cancelled && languageLoadVersionRef.current === loadVersion) {
          setSummaryLang(stored.language);
          setSummaryLangStorage(stored.storage);
        }
      } catch (err) {
        console.error('Failed to load summary language:', err);
        toast.warning('Could not load saved summary language', {
          description: 'Using Auto until meeting metadata can be read.',
        });
        if (!cancelled && languageLoadVersionRef.current === loadVersion) setSummaryLang(null);
      }
    };

    loadSummaryLanguage();

    return () => {
      cancelled = true;
    };
  }, [meeting.id]);

  const persistLatestLanguageSelection = async () => {
    if (languageSaveLoopRunningRef.current) return;
    languageSaveLoopRunningRef.current = true;

    try {
      while (true) {
        const request = latestLanguageSaveRequestRef.current;
        if (!request) return;

        try {
          const saved = await saveMeetingSummaryLanguage(request.meetingId, request.language);
          const latest = latestLanguageSaveRequestRef.current;
          if (
            latest?.version === request.version &&
            activeMeetingIdRef.current === request.meetingId
          ) {
            setSummaryLang(saved.language);
            setSummaryLangStorage(saved.storage);
            if (saved.storage === 'local_fallback') {
              toast.info('Summary language saved on this device', {
                description: 'This meeting has no recording folder, so the preference cannot be written to meeting metadata.',
              });
            }
            if (request.language) {
              addRecent(request.language);
            }
            return;
          }

          if (latest?.version === request.version) return;
        } catch (err) {
          const latest = latestLanguageSaveRequestRef.current;
          if (
            latest?.version === request.version &&
            activeMeetingIdRef.current === request.meetingId
          ) {
            console.error('Failed to persist summary language:', err);
            toast.error('Failed to save summary language');
            setSummaryLang(request.rollback.language);
            setSummaryLangStorage(request.rollback.storage);
            return;
          }

          console.warn('Ignoring failed stale summary language save:', err);
          if (latest?.version === request.version) return;
        }
      }
    } finally {
      languageSaveLoopRunningRef.current = false;
    }
  };

  const handleLangChange = (code: string | null) => {
    const previous = summaryLang;
    const previousStorage = summaryLangStorage;
    const nextStored = code;
    languageLoadVersionRef.current += 1;
    latestLanguageSaveRequestRef.current = {
      version: languageSaveVersionRef.current + 1,
      meetingId: meeting.id,
      language: nextStored,
      rollback: {
        language: previous,
        storage: previousStorage,
      },
    };
    languageSaveVersionRef.current += 1;
    setSummaryLang(nextStored);
    setLangPickerOpen(false);
    void persistLatestLanguageSelection();
  };

  const isSummaryLoading = summaryStatus === 'processing' || summaryStatus === 'summarizing' || summaryStatus === 'regenerating';
  const hasSummary = hasVisibleSummaryContent(aiSummary);

  const languageSlot = (
    <Popover open={langPickerOpen} onOpenChange={setLangPickerOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          title={`Summary language: ${effectiveLangLabel}${isLocalFallbackLanguage ? ' (saved on this device)' : ''}`}
          aria-label="Set summary language"
        >
          <Languages size={18} />
          <span className="hidden @[40rem]:inline">{effectiveLangLabel}</span>
          <ChevronDown size={14} className="text-gray-400" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-auto p-0 border-0 shadow-none bg-transparent"
      >
        <LanguagePickerPopover
          value={summaryLang}
          onChange={handleLangChange}
          onClose={() => setLangPickerOpen(false)}
          autoSubtitle={autoSubtitle}
        />
      </PopoverContent>
    </Popover>
  );

  const header = (
    <div className="@container border-b border-gray-200 bg-white px-5 pb-3 pt-5 dark:bg-paper md:px-8 short:pb-2 short:pt-2">
      <KeepRecordingBanner meetingId={meeting.id} className="mb-4 short:mb-2" />
      <RewriteNotesPrompt
        meetingId={meeting.id}
        hasSummary={hasSummary}
        isSummaryLoading={isSummaryLoading}
        onRewrite={() => onGenerateSummary(customPrompt)}
      />
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="line-clamp-2 font-display text-[26px] font-extrabold leading-tight tracking-[-0.02em] text-ink short:line-clamp-1 short:text-[20px]" title={meetingTitle}>
            {meetingTitle || 'Untitled meeting'}
          </h1>
          <div className="flex min-w-0 items-center gap-1.5 short:hidden">
            <MeetingMetaLine meetingId={meeting.id} createdAt={meeting.created_at} />
            {onPromptChange && (
              <>
                <span aria-hidden="true" className="mt-1 text-sm text-gray-400">·</span>
                <ContextButton value={customPrompt} onChange={onPromptChange} />
              </>
            )}
          </div>
        </div>
        <div className="pt-1.5 short:pt-0">
          <MeetingRecorderButton meetingId={meeting.id} title={meetingTitle || 'Meeting'} />
        </div>
      </div>
      {/* In a narrow window the screens get their own tab instead. */}
      {screensSlot && <div className="mt-3 hidden @[56rem]:block short:hidden">{screensSlot}</div>}
      <div className="mt-3 flex w-full min-w-0 items-center gap-2 short:mt-2">
        <div className="flex-shrink-0 min-w-0">
          <SummaryGeneratorButtonGroup
            modelConfig={modelConfig}
            setModelConfig={setModelConfig}
            onSaveModelConfig={onSaveModelConfig}
            onGenerateSummary={onGenerateSummary}
            onStopGeneration={onStopGeneration}
            customPrompt={customPrompt}
            summaryStatus={summaryStatus}
            availableTemplates={availableTemplates}
            selectedTemplate={selectedTemplate}
            onTemplateSelect={onTemplateSelect}
            hasTranscripts={transcripts.length > 0}
            hasSummary={hasSummary}
            isModelConfigLoading={isModelConfigLoading}
            onOpenModelSettings={onOpenModelSettings}
            languageSlot={transcripts.length > 0 || hasSummary ? languageSlot : undefined}
          />
        </div>

        <div className="ml-auto" aria-hidden="true" />
        {extraActions && <div className="flex-shrink-0">{extraActions}</div>}

        {hasSummary && !isSummaryLoading && (
          <div className="flex-shrink-0">
            <ShareLinkButton
              meetingId={meeting.id}
              title={meetingTitle}
              date={meeting.created_at}
              getMarkdown={async () => {
                const fromEditor = await summaryRef.current?.getMarkdown().catch(() => '');
                return fromEditor || (aiSummary as { markdown?: string } | null)?.markdown || '';
              }}
            />
          </div>
        )}

        {hasSummary && !isSummaryLoading && (isSummaryDirty || isSaving) && (
          <div className="flex-shrink-0">
            <SummaryUpdaterButtonGroup isSaving={isSaving} isDirty={isSummaryDirty} onSave={onSaveAll} />
          </div>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" aria-label="More" title="More" className="flex-shrink-0 px-2">
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              disabled={!hasSummary || isSummaryLoading}
              onClick={() => {
                Analytics.trackButtonClick('copy_summary', 'meeting_details');
                void onCopySummary();
              }}
            >
              Copy notes
            </DropdownMenuItem>
            {moreItems.map((item) => (
              <DropdownMenuItem key={item.label} disabled={item.disabled} onClick={item.onSelect}>
                {item.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );

  if (part === 'header') return header;

  return (
    <div className="flex-1 min-w-0 flex flex-col bg-white dark:bg-paper overflow-hidden h-full w-full @container">
      {part === 'all' && header}

      {isSummaryLoading ? (
        <SummaryProgress meetingId={meeting.id} />
      ) : !hasSummary ? (
        <EmptyStateSummary
          onGenerate={() => onGenerateSummary(customPrompt)}
          hasModel={modelConfig.provider !== null && modelConfig.model !== null}
          isGenerating={isSummaryLoading}
          error={summaryError}
        />
      ) : (
        <div className="flex-1 overflow-y-auto overflow-x-auto min-h-0">
          <div className="mn-notes w-full max-w-[760px] py-6 pl-1 pr-5 md:pr-8 short:py-3">
            <NotesSourceFinder meetingId={meeting.id}>
            <BlockNoteSummaryView
              ref={summaryRef}
              summaryData={aiSummary}
              onSave={onSaveSummary}
              onSummaryChange={onSummaryChange}
              onDirtyChange={onDirtyChange}
              status={summaryStatus}
              error={summaryError}
              onRegenerateSummary={() => {
                Analytics.trackButtonClick('regenerate_summary', 'meeting_details');
                onRegenerateSummary();
              }}
              meeting={{
                id: meeting.id,
                title: meetingTitle,
                created_at: meeting.created_at
              }}
            />
            </NotesSourceFinder>
            <SummaryRunLine meetingId={meeting.id} status={summaryStatus} />
          </div>
          <AskBar meetingId={meeting.id} />
          {summaryStatus !== 'idle' && (
            <div className={`mt-4 p-4 rounded-lg ${summaryStatus === 'error' ? 'bg-red-100 text-red-700' :
              summaryStatus === 'completed' ? 'bg-green-100 text-green-700' :
                'bg-indigo-100 text-indigo-700'
              }`}>
              <p className="text-sm font-medium">{getSummaryStatusMessage(summaryStatus)}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
