import { type ReactNode, type ComponentType, type ComponentPropsWithRef } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../../components/ui/tooltip';
import { Bot, ChevronRight, SquareTerminal } from 'lucide-react';
import { PuddleGlyph } from '../../../../components/puddle-glyph';
import { cn } from '../../../../lib/utils';

/**
 * While any project name is being dragged, every group's session list collapses
 * (0fr grid row) so the list reads as just the project names — the dragged name
 * repositions against its neighbours, exactly like a homescreen card.
 */
export function CollapsibleSessions({
  collapsed,
  id,
  children,
}: {
  collapsed: boolean;
  id?: string;
  children: ReactNode;
}) {
  return (
    <div
      id={id}
      data-session-accordion
      data-collapsed={collapsed}
      inert={collapsed}
      aria-hidden={collapsed}
      className={cn(
        'session-accordion grid min-h-0 transition-[grid-template-rows,opacity] duration-200 ease-out',
        collapsed ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100',
      )}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}

export function ProjectSessionsToggle({
  name,
  collapsed,
  controls,
  onClick,
}: {
  name: string;
  collapsed: boolean;
  controls: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${name}`}
      aria-expanded={!collapsed}
      aria-controls={controls}
      onClick={onClick}
      className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-md text-fg-muted hover:bg-explorer-hover hover:text-fg"
    >
      <ChevronRight
        className={cn('size-3 transition-transform', !collapsed && 'rotate-90')}
        aria-hidden
      />
    </button>
  );
}

export function SessionIslandToggle({
  icon: Icon,
  label,
  count,
  expanded,
  className,
  ...props
}: ComponentPropsWithRef<'button'> & {
  icon: ComponentType<{ className?: string }>;
  label: string;
  count: number;
  expanded: boolean;
}) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      className={cn(
        'flex w-full shrink-0 cursor-pointer items-center gap-1.5 px-3 py-1.5 text-2xs uppercase tracking-wide text-fg-gold transition-colors hover:text-fg',
        className,
      )}
      {...props}
    >
      <ChevronRight
        className={cn('size-3 transition-transform', expanded && 'rotate-90')}
        aria-hidden
      />
      <Icon className="size-3" />
      <span>{label}</span>
      <span className="ml-auto tabular-nums">{count}</span>
    </button>
  );
}

export function IconButton({
  icon: Icon,
  label,
  onClick,
  // Downwards by default: these buttons head a sidebar, so this is the topmost
  // row under the title bar and an upward tooltip covered the macOS traffic
  // lights (the left navigator's icon row does the same).
  tooltipSide = 'bottom',
}: {
  icon: ComponentType<{ className?: string }>;
  label: string;
  onClick: () => void;
  tooltipSide?: 'left' | 'bottom' | 'top' | 'right';
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          onClick={onClick}
          data-sidebar-motion={`sessions-control-${label === 'Show sessions' || label === 'Hide sessions' ? 'toggle' : label}`}
          className="flex items-center rounded-md p-1.5 text-fg transition-colors hover:bg-elevated"
        >
          <Icon className="size-4" />
        </button>
      </TooltipTrigger>
      <TooltipContent side={tooltipSide}>{label}</TooltipContent>
    </Tooltip>
  );
}

export function SessionCreateActions({
  onNewSession,
  onNewTerminal,
  onNewHuddle,
  tooltipSide,
  wallpaperInk = true,
}: {
  onNewSession: () => void;
  onNewTerminal: () => void;
  onNewHuddle?: () => void;
  tooltipSide: 'left' | 'right' | 'top' | 'bottom';
  wallpaperInk?: boolean;
}) {
  return (
    <div
      role="group"
      aria-label="Create sessions"
      data-wallpaper-ink={wallpaperInk ? '' : undefined}
      className="session-create-actions flex shrink-0 flex-col items-center gap-1"
    >
      <IconButton icon={Bot} label="New agent" onClick={onNewSession} tooltipSide={tooltipSide} />
      <IconButton
        icon={SquareTerminal}
        label="New terminal"
        onClick={onNewTerminal}
        tooltipSide={tooltipSide}
      />
      {onNewHuddle && (
        <IconButton
          icon={PuddleGlyph}
          label="New huddle"
          onClick={onNewHuddle}
          tooltipSide={tooltipSide}
        />
      )}
    </div>
  );
}
