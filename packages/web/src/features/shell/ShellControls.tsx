import type { ReactNode } from 'react';
import { Settings } from 'lucide-react';
import { ControlTray } from '../../components/ui/control-tray';
import { Button } from '../../components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip';
import { LayoutsPopover } from '../layouts/LayoutsPopover';
import { ScratchpadPopover } from '../scratchpad/ScratchpadPopover';
import { ProfilePanel } from '../profile/ProfilePanel';
import { cn } from '../../lib/utils';
import { openSettings } from '../../lib/navigation/hash-route';

export function ShellControls({
  home = false,
  draggable = false,
  children,
}: {
  home?: boolean;
  draggable?: boolean;
  children?: ReactNode;
}) {
  return (
    <ControlTray
      wallpaperInk
      label={home ? 'Project actions' : 'Workspace controls'}
      className={cn(
        'shell-header-actions h-full justify-self-end rounded-none!',
        home && 'desk-header-tools',
        // Empty tray space is native title-bar chrome; only the controls
        // (including the profile's inline rename field) opt out of dragging.
        draggable && 'cursor-default [-webkit-app-region:drag]',
        draggable &&
          '[&>button]:[-webkit-app-region:no-drag] [&>.profile-trigger]:[-webkit-app-region:no-drag]',
      )}
    >
      {children}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size={home ? 'sm' : 'icon'}
            className="compact:h-7 compact:w-7"
            onClick={() => openSettings()}
          >
            <Settings />
            <span className={home ? undefined : 'sr-only'}>Settings</span>
          </Button>
        </TooltipTrigger>
        <TooltipContent>Settings</TooltipContent>
      </Tooltip>
      {/* Layouts, scratchpad and profile all anchor under their triggers —
            top-right, never centre stage (SPEC §11). */}
      <LayoutsPopover showTrigger={!home} />
      <ScratchpadPopover showTrigger={!home} />
      <ProfilePanel />
    </ControlTray>
  );
}
