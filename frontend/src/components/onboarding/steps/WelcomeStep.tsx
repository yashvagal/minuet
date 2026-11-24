import React from 'react';
import Image from 'next/image';
import { Lock, Sparkles, Cpu } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { OnboardingContainer } from '../OnboardingContainer';
import { useOnboarding } from '@/contexts/OnboardingContext';

export function WelcomeStep() {
  const { goNext } = useOnboarding();

  const features = [
    {
      icon: Lock,
      title: 'Your data never leaves your device',
    },
    {
      icon: Sparkles,
      title: 'Summaries and action items, written for you',
    },
    {
      icon: Cpu,
      title: 'Works offline, no cloud required',
    },
  ];

  return (
    <OnboardingContainer
      title="Welcome to Minuet"
      description="Record. Transcribe. Summarize. All on your device."
      step={1}
      hideProgress={true}
    >
      <div className="flex flex-col items-center space-y-8">
        <Image src="/minuet-mark.svg" alt="" width={56} height={56} className="order-first -mt-2" priority />

        {/* Features Card */}
        <div className="w-full max-w-md bg-white rounded-2xl border border-gray-200 shadow-[0_1px_2px_rgba(30,42,33,0.05),0_18px_40px_rgba(30,42,33,0.08)] p-6 space-y-4">
          {features.map((feature, index) => {
            const Icon = feature.icon;
            return (
              <div key={index} className="flex items-start gap-3">
                <div className="flex-shrink-0 mt-0.5">
                  <div className="w-7 h-7 rounded-full bg-sage flex items-center justify-center">
                    <Icon className="w-3.5 h-3.5 text-moss" />
                  </div>
                </div>
                <p className="pt-1 text-[15px] text-gray-800 leading-relaxed">{feature.title}</p>
              </div>
            );
          })}
        </div>

        {/* CTA Section */}
        <div className="w-full max-w-xs space-y-3">
          <Button
            onClick={goNext}
            className="w-full h-12 rounded-full bg-ink hover:bg-moss text-white text-[15px] font-semibold"
          >
            Get started
          </Button>
          <p className="text-xs text-center text-gray-500">Takes less than 3 minutes</p>
        </div>
      </div>
    </OnboardingContainer>
  );
}
