'use client';

import React, { useEffect, useState } from 'react';
import { OnboardingContainer } from '@/components/onboarding/OnboardingContainer';
import { Button } from '@/components/ui/button';
import { useCalendar } from '@/lib/workspace/calendar';
import { loadWorkspace, useWorkspace } from '@/lib/workspace/store';
import { CalendarConnect } from './CalendarConnect';

/**
 * The last setup screen, shown once after onboarding: connect a calendar or skip. Uses the onboarding
 * container so it looks like the steps before it.
 */
export function CalendarWelcome() {
  const [seen, setSeen] = useWorkspace('calendarPromptSeen');
  const { connected } = useCalendar();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    loadWorkspace().then(() => setReady(true));
  }, []);
  if (!ready || seen) return null;

  return (
    <OnboardingContainer
      title="Connect your calendar"
      description="Minuet shows what's coming up, names your notes after the meeting, and pops up 10 minutes before it starts."
      step={1}
      hideProgress
    >
      <div className="mx-auto w-full max-w-md space-y-6">
        <CalendarConnect compact />
        <Button onClick={() => setSeen(true)} className="h-11 w-full bg-gray-900 text-white hover:bg-gray-800">
          {connected ? 'Done' : 'Skip for now'}
        </Button>
      </div>
    </OnboardingContainer>
  );
}
