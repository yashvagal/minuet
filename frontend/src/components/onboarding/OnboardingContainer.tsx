import React from 'react';
import Image from 'next/image';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ProgressIndicator } from './shared/ProgressIndicator';
import { useOnboarding } from '@/contexts/OnboardingContext';
import type { OnboardingContainerProps } from '@/types/onboarding';

export function OnboardingContainer({
  title,
  description,
  children,
  step,
  totalSteps = 5,
  stepOffset = 0,
  hideProgress = false,
  mark = false,
  className,
  showNavigation = false,
  onNext,
  onPrevious,
  canGoNext = true,
  canGoPrevious = true,
}: OnboardingContainerProps) {
  const { goToStep, goPrevious, goNext } = useOnboarding();

  const handlePrevious = () => {
    if (onPrevious) {
      onPrevious();
    } else {
      goPrevious();
    }
  };

  const handleNext = () => {
    if (onNext) {
      onNext();
    } else {
      goNext();
    }
  };

  const handleStepClick = (s: number) => {
    goToStep(s + stepOffset);
  };

  return (
    // Steps sit in the middle of the window; a step taller than the window scrolls instead of clipping.
    <div className="fixed inset-0 bg-paper z-50 overflow-y-auto">
      <div className="min-h-full flex items-center justify-center px-6 py-10">
        <div className={cn('w-full max-w-2xl flex flex-col', className)}>
          {/* Progress Indicator with Navigation - Fixed */}
          {step && !hideProgress && (
            <div className="mb-2 relative flex-shrink-0">
              {/* Navigation Buttons */}
              {showNavigation && (
                <div className="absolute top-1/2 -translate-y-1/2 left-0 right-0 flex justify-between pointer-events-none">
                  <button
                    onClick={handlePrevious}
                    disabled={!canGoPrevious || step === 1}
                    className={cn(
                      'pointer-events-auto w-8 h-8 rounded-full bg-white border border-gray-200 shadow-sm flex items-center justify-center transition-all duration-200',
                      canGoPrevious && step !== 1
                        ? 'hover:bg-gray-50 hover:shadow-md hover:scale-110 text-gray-700'
                        : 'opacity-0 cursor-not-allowed'
                    )}
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>

                  <button
                    onClick={handleNext}
                    disabled={!canGoNext || step === totalSteps}
                    className={cn(
                      'pointer-events-auto w-8 h-8 rounded-full bg-white border border-gray-200 shadow-sm flex items-center justify-center transition-all duration-200',
                      canGoNext && step !== totalSteps
                        ? 'hover:bg-gray-50 hover:shadow-md hover:scale-110 text-gray-700'
                        : 'opacity-0 cursor-not-allowed'
                    )}
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}

              {/* Progress Indicator */}
              <ProgressIndicator current={step} total={totalSteps} onStepClick={handleStepClick} />
            </div>
          )}

          {/* Header - Fixed */}
          <div className="mb-4 text-center space-y-3 flex-shrink-0">
            {mark && <Image src="/minuet-mark.svg" alt="" width={56} height={56} className="mx-auto mb-5" priority />}
            <h1 className="font-display text-[44px] font-extrabold leading-[1] tracking-[-0.04em] text-ink animate-fade-in-up">{title}</h1>
            {description && (
              <p className="text-[17px] text-gray-600 max-w-md mx-auto animate-fade-in-up delay-75">
                {description}
              </p>
            )}
          </div>

          <div className="space-y-6">{children}</div>
        </div>
      </div>
    </div>
  );
}
