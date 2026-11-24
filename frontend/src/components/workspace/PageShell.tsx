'use client';

import React from 'react';

export function PageShell({ title, description, actions, children }: { title: string; description?: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="h-screen overflow-y-auto bg-paper">
      <div className="mx-auto w-full max-w-4xl px-8 pt-10 pb-16">
        <div className="mb-8 flex items-start justify-between gap-4">
          <div>
            <h1 className="font-display text-[34px] font-bold leading-[1.05] tracking-[-0.03em] text-ink">{title}</h1>
            {description && <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-gray-600">{description}</p>}
          </div>
          {actions}
        </div>
        {children}
      </div>
    </div>
  );
}
