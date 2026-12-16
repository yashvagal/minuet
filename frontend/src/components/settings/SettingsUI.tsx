'use client';

import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

/**
 * Shared building blocks for every Settings tab, so cards, headings, spacing and controls line up the same way
 * everywhere: one card style, one row layout, and controls pinned to the first line of their row's title.
 */

/** The heading and stack of cards for one Settings tab. */
export function SettingsPanel({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-4" aria-labelledby={`settings-${slug(title)}`}>
      <header className="pb-1">
        <h2 id={`settings-${slug(title)}`} className="font-display text-[22px] font-bold tracking-[-0.02em] text-ink">
          {title}
        </h2>
        {description && <p className="mt-1 max-w-[62ch] text-sm leading-6 text-gray-600">{description}</p>}
      </header>
      {children}
    </section>
  );
}

/** A small label above a group of cards inside a tab. */
export function SettingsGroupLabel({ children }: { children: ReactNode }) {
  return <h3 className="pt-4 text-xs font-semibold uppercase tracking-[0.08em] text-gray-500">{children}</h3>;
}

/** One card. With a title it gets a header; rows inside are separated by hairlines. */
export function SettingsCard({
  title,
  description,
  icon,
  action,
  children,
  className,
}: {
  title?: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('@container rounded-xl border border-gray-200 bg-white p-5', className)}>
      {title && (
        <div className="flex flex-col gap-3 @[30rem]:flex-row @[30rem]:items-start @[30rem]:justify-between @[30rem]:gap-4">
          <div className="min-w-0 flex-1">
            <h3 className="flex items-center gap-2 text-[15px] font-semibold leading-6 text-ink">
              {icon}
              {title}
            </h3>
            {description && <p className="mt-0.5 text-sm leading-6 text-gray-600">{description}</p>}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </div>
      )}
      {children && <div className={cn(title && 'mt-4', 'divide-y divide-gray-100 [&>*]:py-4 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0')}>{children}</div>}
    </div>
  );
}

/**
 * A setting: title and explanation on the left, its control on the right. The control lines up with the first
 * line of the title whether the explanation is one line or four.
 */
export function SettingRow({
  title,
  description,
  control,
  children,
  htmlFor,
}: {
  title: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
  htmlFor?: string;
}) {
  const Title = htmlFor ? 'label' : 'p';
  return (
    <div className="@container">
      {/* Narrow cards (half and quarter snaps) put the control under the text instead of squeezing the text. */}
      <div className="flex flex-col gap-3 @[30rem]:flex-row @[30rem]:items-start @[30rem]:justify-between @[30rem]:gap-6">
        <div className="min-w-0 flex-1">
          <Title {...(htmlFor ? { htmlFor } : {})} className="block text-sm font-medium leading-6 text-ink">
            {title}
          </Title>
          {description && <div className="mt-0.5 max-w-[68ch] text-sm leading-6 text-gray-600">{description}</div>}
        </div>
        {control && <div className="flex min-h-6 shrink-0 items-center">{control}</div>}
      </div>
      {children && <div className="mt-3">{children}</div>}
    </div>
  );
}

/** A standalone row card: the common case of one setting in its own card. */
export function SettingCard(props: Parameters<typeof SettingRow>[0] & { className?: string }) {
  const { className, ...row } = props;
  return (
    <div className={cn('rounded-xl border border-gray-200 bg-white p-5', className)}>
      <SettingRow {...row} />
    </div>
  );
}

/** Native select styled to match. */
export const selectClass =
  'h-9 rounded-lg border border-gray-300 bg-white px-2.5 text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-moss disabled:opacity-50';

/** Secondary (outlined) button used across Settings. */
export const secondaryButtonClass =
  'inline-flex h-9 shrink-0 items-center gap-2 rounded-full border border-gray-300 bg-white px-4 text-sm font-medium text-ink hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss focus-visible:ring-offset-2 disabled:opacity-50';

/** Primary (ink) button used across Settings. */
export const primaryButtonClass =
  'inline-flex h-9 shrink-0 items-center gap-2 rounded-full bg-ink px-4 text-sm font-semibold text-paper hover:bg-moss focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss focus-visible:ring-offset-2 disabled:opacity-50';

function slug(text: string) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}
