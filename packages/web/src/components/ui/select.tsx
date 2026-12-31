import * as SelectPrimitive from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';
import * as React from 'react';
import { cn } from '../../lib/utils';
import { fieldSurface, menuHighlightRadix, menuRow, menuSurface } from './recipes';
// Fork: a closed list renders only its chosen option on the first frame.
import { SelectRoot, useFirstFrameOptions } from './fork-select-first-frame';

export const Select = SelectRoot;
export const SelectValue = SelectPrimitive.Value;

export function SelectTrigger({
  className,
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Trigger>) {
  return (
    <SelectPrimitive.Trigger
      className={cn(
        'flex h-[var(--ui-field-height)] w-full cursor-pointer items-center justify-between gap-2 px-2.5 [&>span]:truncate',
        fieldSurface,
        className,
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <ChevronDown className="size-3.5 shrink-0 text-fg-muted" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

export function SelectContent({
  className,
  children,
  position = 'popper',
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Content>) {
  const options = useFirstFrameOptions(children);
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        position={position}
        sideOffset={4}
        className={cn(
          'z-50 max-h-72 min-w-[var(--radix-select-trigger-width)] max-w-[var(--radix-select-content-available-width)] overflow-y-auto',
          menuSurface,
          'overlay-select-motion',
          className,
        )}
        {...props}
      >
        <SelectPrimitive.Viewport>{options}</SelectPrimitive.Viewport>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}

export function SelectItem({
  className,
  children,
  detail,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Item> & {
  /**
   * Menu-only annotation rendered beside the label while the list is open.
   * It sits OUTSIDE ItemText, so the collapsed trigger's SelectValue (which
   * mirrors ItemText alone) never shows it — long detail cannot overflow the
   * trigger.
   */
  detail?: React.ReactNode;
}) {
  return (
    <SelectPrimitive.Item
      className={cn(menuRow, menuHighlightRadix, 'py-1.5 pl-7 pr-2', className)}
      {...props}
    >
      <span className="absolute left-2 flex size-3.5 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <Check className="size-3.5" />
        </SelectPrimitive.ItemIndicator>
      </span>
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      {detail}
    </SelectPrimitive.Item>
  );
}
