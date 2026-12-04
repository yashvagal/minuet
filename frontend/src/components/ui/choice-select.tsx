'use client';

import * as SelectPrimitive from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';

import { cn } from '@/lib/utils';

export interface ChoiceOption<T extends string | number> {
  value: T;
  label: string;
  disabled?: boolean;
}

interface ChoiceSelectProps<T extends string | number> {
  value: T;
  options: ChoiceOption<T>[];
  onChange: (value: T) => void;
  id?: string;
  'aria-label'?: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * Minuet's dropdown. Native <select> menus are drawn by Windows and macOS and ignore dark mode
 * (grey highlight, square corners), so every choice list uses this instead.
 */
export function ChoiceSelect<T extends string | number>({
  value,
  options,
  onChange,
  id,
  disabled,
  size = 'md',
  className,
  ...rest
}: ChoiceSelectProps<T>) {
  return (
    <SelectPrimitive.Root
      value={String(value)}
      disabled={disabled}
      onValueChange={(next) => {
        const picked = options.find((option) => String(option.value) === next);
        if (picked) onChange(picked.value);
      }}
    >
      <SelectPrimitive.Trigger
        id={id}
        aria-label={rest['aria-label']}
        className={cn(
          'inline-flex shrink-0 items-center justify-between gap-2 whitespace-nowrap border border-gray-300 bg-white text-left text-sm text-ink transition-colors hover:border-gray-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-moss data-[state=open]:border-moss disabled:cursor-not-allowed disabled:opacity-50',
          size === 'sm' ? 'h-8 rounded-lg pl-2.5 pr-2' : 'h-10 rounded-xl pl-3.5 pr-3',
          className,
        )}
      >
        <span className="truncate">
          <SelectPrimitive.Value />
        </span>
        <SelectPrimitive.Icon asChild>
          <ChevronDown className="h-4 w-4 shrink-0 text-gray-500" aria-hidden="true" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={6}
          collisionPadding={12}
          className="z-[200] max-h-[min(320px,var(--radix-select-content-available-height))] min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-xl border border-gray-200 bg-white text-ink shadow-[0_10px_30px_rgba(23,33,26,0.14)] data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 dark:shadow-[0_10px_30px_rgba(0,0,0,0.45)]"
        >
          <SelectPrimitive.Viewport className="p-1.5">
            {options.map((option) => (
              <SelectPrimitive.Item
                key={String(option.value)}
                value={String(option.value)}
                disabled={option.disabled}
                className="relative flex h-9 cursor-pointer select-none items-center rounded-lg pl-3 pr-9 text-sm text-ink outline-none data-[disabled]:cursor-not-allowed data-[highlighted]:bg-gray-100 data-[state=checked]:font-semibold data-[disabled]:opacity-50 dark:data-[highlighted]:bg-sage"
              >
                <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
                <SelectPrimitive.ItemIndicator className="absolute right-3 inline-flex">
                  <Check className="h-4 w-4 text-moss" aria-hidden="true" />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
