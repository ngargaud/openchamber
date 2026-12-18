import React from 'react';
import { GuestIcon } from '@/components/layout/GuestRailIcon';
import { TooltipLabelWithShortcut } from '@/components/ui/action-toolbar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { formatShortcutForDisplay, getEffectiveShortcutCombo } from '@/lib/shortcuts';
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/useUIStore';
import { sessionTreeRowPaddingLeft } from '../sessions/sessionTreeGeometry';
import type { SidebarPage } from './useSidebarPages';

export const SidebarPageRow: React.FC<{ page: SidebarPage }> = ({ page }) => {
  const shortcutOverrides = useUIStore((state) => state.shortcutOverrides);
  const shortcut = page.shortcut ? formatShortcutForDisplay(getEffectiveShortcutCombo(page.shortcut, shortcutOverrides), '') : '';
  const row = (
    <button
      type="button"
      onClick={page.disabled ? undefined : page.toggle}
      aria-pressed={page.open}
      aria-disabled={page.disabled || undefined}
      style={{ paddingInlineStart: sessionTreeRowPaddingLeft(0) }}
      className={cn(
        'my-px flex w-full items-center gap-1.5 rounded-md py-[5px] pe-2.5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        page.open ? 'oc-selected text-interactive-selection-foreground' : 'hover:bg-interactive-hover/60',
        page.disabled && 'cursor-not-allowed opacity-50 hover:bg-transparent',
      )}
    >
      <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center text-muted-foreground">
        <GuestIcon icon={page.icon} iconSrc={page.iconSrc ?? undefined} className="size-3.5" />
      </span>
      <span className={cn('min-w-0 flex-1 truncate typography-ui-label', page.open ? 'text-interactive-selection-foreground' : 'oc-title-rest')} dir="auto">
        {page.label}
      </span>
    </button>
  );
  if (!shortcut && !page.disabledReason) return row;
  return (
    <Tooltip>
      <TooltipTrigger asChild><span className="block">{row}</span></TooltipTrigger>
      <TooltipContent side="top">
        {page.disabledReason ? <span>{page.disabledReason}</span> : <TooltipLabelWithShortcut label={page.label} shortcut={shortcut} />}
      </TooltipContent>
    </Tooltip>
  );
};
