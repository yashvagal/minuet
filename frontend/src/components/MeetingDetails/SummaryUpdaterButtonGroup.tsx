"use client";

import { Button } from '@/components/ui/button';
import { Save, Loader2 } from 'lucide-react';
import Analytics from '@/lib/analytics';

interface SummaryUpdaterButtonGroupProps {
  isSaving: boolean;
  isDirty: boolean;
  onSave: () => Promise<void>;
}

/** Shown only while there are edits to save; Copy notes lives in the More menu. */
export function SummaryUpdaterButtonGroup({ isSaving, isDirty, onSave }: SummaryUpdaterButtonGroupProps) {
  return (
    <Button
      variant="outline"
      size="sm"
      className={isDirty ? 'bg-sage text-ink' : ''}
      title={isSaving ? 'Saving' : 'Save changes'}
      aria-label={isSaving ? 'Saving' : 'Save changes'}
      onClick={() => {
        Analytics.trackButtonClick('save_changes', 'meeting_details');
        void onSave();
      }}
      disabled={isSaving}
    >
      {isSaving ? <Loader2 className="animate-spin" /> : <Save />}
      <span className="hidden @[30rem]:inline">{isSaving ? 'Saving...' : 'Save'}</span>
    </Button>
  );
}
