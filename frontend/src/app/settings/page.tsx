'use client';

import { StartWithWindows } from '@/components/StartWithWindows';
import { ImportMeetings } from '@/components/ImportMeetings';
import { PlanSettings } from '@/components/PlanSettings';
import { AppearanceSettings } from '@/components/AppearanceSettings';
import { MemorySettings } from '@/components/MemorySettings';
import { UpdateSettings } from '@/components/UpdateSettings';
import { SpeakerNamesSettings } from '@/components/SpeakerNamesSettings';
import { SlideCatcherSettings } from '@/components/SlideCatcherSettings';
import { AutoStopSettings } from '@/components/AutoStopSettings';
import { CoachNudgesSettings } from '@/components/CoachNudgesSettings';
import React, { useState, useEffect, useRef } from 'react';
import { startTour } from '@/components/workspace/AppTour';
import { ArrowLeft, Settings2, Mic, Database as DatabaseIcon, SparkleIcon, FlaskConical, Keyboard, Plug, CalendarDays, UserRound, ShieldCheck } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { invoke } from '@tauri-apps/api/core';
import { TranscriptSettings } from '@/components/TranscriptSettings';
import { RecordingSettings } from '@/components/RecordingSettings';
import { PreferenceSettings } from '@/components/PreferenceSettings';
import { SummaryModelSettings } from '@/components/SummaryModelSettings';
import { BetaSettings } from '@/components/BetaSettings';
import { DictationSettings } from '@/components/DictationSettings';
import { ConnectionsSettings } from '@/components/ConnectionsSettings';
import { CalendarSettings } from '@/components/workspace/CalendarSettings';
import { PrivacySettings } from '@/components/workspace/PrivacySettings';
import { ProfileSettings } from '@/components/workspace/ProfileSettings';
import { SharingSettings } from '@/components/workspace/SharingSettings';
import { useConfig } from '@/contexts/ConfigContext';
import { SettingCard, SettingsPanel, primaryButtonClass } from '@/components/settings/SettingsUI';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { ChoiceSelect } from '@/components/ui/choice-select';

// Tabs configuration (constant)
const TABS = [
  { value: 'general', label: 'General', icon: Settings2 },
  { value: 'profile', label: 'Profile', icon: UserRound },
  { value: 'calendar', label: 'Calendar', icon: CalendarDays },
  { value: 'recording', label: 'Recordings', icon: Mic },
  { value: 'Transcriptionmodels', label: 'Transcription', icon: DatabaseIcon },
  { value: 'summaryModels', label: 'Summary', icon: SparkleIcon },
  { value: 'dictation', label: 'Dictation', icon: Keyboard },
  { value: 'connections', label: 'Connections', icon: Plug },
  { value: 'privacy', label: 'Privacy', icon: ShieldCheck },
  { value: 'beta', label: 'Beta', icon: FlaskConical }
] as const;

export default function SettingsPage() {
  const router = useRouter();
  const { transcriptModelConfig, setTranscriptModelConfig } = useConfig();

  const [activeTab, setActiveTab] = useState('general');
  // The section list sits on the left when there's room for it next to the settings (about 760px).
  const bodyRef = useRef<HTMLDivElement>(null);
  const [listed, setListed] = useState(true);
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const measure = () => setListed(el.clientWidth >= 760);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Links like /settings?tab=calendar open that tab.
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get('tab');
    if (wanted && TABS.some((tab) => tab.value === wanted)) setActiveTab(wanted);
  }, []);
  // Load saved transcript configuration on mount
  useEffect(() => {
    const loadTranscriptConfig = async () => {
      try {
        const config = await invoke('api_get_transcript_config') as any;
        if (config) {
          console.log('Loaded saved transcript config:', config);
          setTranscriptModelConfig({
            provider: config.provider || 'localWhisper',
            model: config.model || 'large-v3',
            apiKey: config.apiKey || null
          });
        }
      } catch (error) {
        console.error('Failed to load transcript config:', error);
      }
    };
    loadTranscriptConfig();
  }, [setTranscriptModelConfig]);

  return (
    <div className="h-screen bg-paper flex flex-col">
      {/* Fixed Header */}
      <div className="sticky top-0 z-10 bg-paper border-b border-gray-200">
        <div className="max-w-6xl mx-auto px-8 py-6 short:px-5 short:py-3">
          <div className="flex items-center gap-4">
            <button
              onClick={() => router.back()}
              className="flex items-center gap-1.5 rounded-full px-2 py-1 text-sm text-gray-600 hover:bg-white hover:text-ink transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back</span>
            </button>
            <h1 className="font-display text-[34px] font-bold leading-none tracking-[-0.03em] text-ink short:text-[24px]">Settings</h1>
          </div>
        </div>
      </div>

      {/* Scrollable content: tab list on the left on wide windows, a row of tabs on top on narrow ones. */}
      <div className="flex-1 overflow-y-auto">
        <div ref={bodyRef} className="mx-auto max-w-6xl px-8 pb-16 pt-6 short:px-5 short:pt-3">
          <Tabs
            value={activeTab}
            onValueChange={setActiveTab}
            orientation="vertical"
            className={listed ? 'flex flex-row items-start gap-10' : 'flex flex-col gap-5'}
          >
            {listed ? (
              <TabsList
                aria-label="Settings sections"
                className="sticky top-0 flex h-auto w-48 shrink-0 flex-col items-stretch justify-start gap-1 rounded-none bg-transparent p-0"
              >
                {TABS.map((tab) => {
                  const Icon = tab.icon;
                  return (
                    <TabsTrigger
                      key={tab.value}
                      value={tab.value}
                      className="flex h-9 shrink-0 items-center justify-start gap-2.5 rounded-lg border border-transparent bg-transparent px-3 text-sm font-normal text-gray-600 shadow-none transition-colors hover:bg-white/70 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss data-[state=active]:border-gray-200 data-[state=active]:bg-white data-[state=active]:font-medium data-[state=active]:text-ink data-[state=active]:shadow-none"
                    >
                      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                      {tab.label}
                    </TabsTrigger>
                  );
                })}
              </TabsList>
            ) : (
              // Narrow windows (half and quarter snaps): a section picker instead of a tab row that runs off the edge.
              <ChoiceSelect
                value={activeTab}
                options={TABS.map((tab) => ({ value: tab.value as string, label: tab.label }))}
                onChange={setActiveTab}
                aria-label="Settings section"
                className="w-full max-w-xs"
              />
            )}

            <div className="min-w-0 max-w-3xl flex-1">
            <TabsContent value="general" className="mt-0">
              <SettingsPanel title="General" description="Updates, your plan, how Minuet looks and starts, bringing past meetings in, and where your files live.">
                <UpdateSettings />
                <SettingCard
                  title="Tour of Minuet"
                  description="A one-minute walk through recording, notes, Ask Minuet, agents, dictation and privacy."
                  control={
                    <button
                      onClick={() => {
                        router.push('/');
                        setTimeout(startTour, 400);
                      }}
                      className={primaryButtonClass}
                    >
                      Take the tour
                    </button>
                  }
                />
                <PlanSettings />
                <AppearanceSettings />
                <StartWithWindows />
                <ImportMeetings />
                <PreferenceSettings />
                <MemorySettings />
              </SettingsPanel>
            </TabsContent>
            <TabsContent value="profile" className="mt-0">
              <ProfileSettings />
            </TabsContent>
            <TabsContent value="calendar" className="mt-0">
              <CalendarSettings />
            </TabsContent>
            <TabsContent value="recording" className="mt-0">
              <SettingsPanel title="Recordings" description="What Minuet keeps from each meeting, which devices it listens to, and when it stops on its own.">
                <RecordingSettings />
                <AutoStopSettings />
                <SlideCatcherSettings />
                <CoachNudgesSettings />
              </SettingsPanel>
            </TabsContent>
            <TabsContent value="Transcriptionmodels" className="mt-0">
              <SettingsPanel title="Transcription" description="How speech becomes text, and how Minuet tells the people on a call apart. Everything here runs on this computer.">
                <TranscriptSettings
                  transcriptModelConfig={transcriptModelConfig}
                  setTranscriptModelConfig={setTranscriptModelConfig}
                />
                <SpeakerNamesSettings />
              </SettingsPanel>
            </TabsContent>
            <TabsContent value="summaryModels" className="mt-0">
              <SummaryModelSettings />
            </TabsContent>
            <TabsContent value="dictation" className="mt-0">
              <DictationSettings />
            </TabsContent>
            <TabsContent value="connections" className="mt-0">
              <SettingsPanel title="Connections" description="Send each meeting's notes somewhere else once its summary is ready. Audio never leaves this computer: only the title, date, summary, your notes, action items and (if you choose) the transcript text.">
                <ConnectionsSettings />
                <SharingSettings />
              </SettingsPanel>
            </TabsContent>
            <TabsContent value="privacy" className="mt-0">
              <PrivacySettings />
            </TabsContent>
            <TabsContent value="beta" className="mt-0">
              <BetaSettings />
            </TabsContent>
            </div>
          </Tabs>
        </div>
      </div>
    </div>
  );
};
