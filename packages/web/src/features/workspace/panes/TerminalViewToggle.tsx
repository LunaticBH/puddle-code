import type { TerminalTabView } from '@puddle/shared';
import { MessagesSquare, TerminalSquare } from 'lucide-react';
import { ControlTray } from '../../../components/ui/control-tray';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../components/ui/tooltip';

const VIEWS: { view: TerminalTabView; label: string; Icon: typeof MessagesSquare }[] = [
  { view: 'chat', label: 'Chat', Icon: MessagesSquare },
  { view: 'terminal', label: 'Terminal', Icon: TerminalSquare },
];

/**
 * The one switch between an agent tab's chat and its terminal (chat-mode C7,
 * SPEC §8). Two compact positions, Chat and Terminal, each named by its label
 * and tooltip; the selection slides between them through the shared tray
 * marker, and reduced motion makes it change in place. In a tab strip it sits
 * in the chip itself and stays visible without hover; a lone tab, which has no
 * chip, keeps it in its hover tray so nothing floats over the pane. There is
 * deliberately no second toggle in the chat and no floating action over the
 * terminal (HUMANS.md: related actions share one tray, no duplicate state
 * indicators).
 */
export function TerminalViewToggle({
  motionId,
  view,
  onSetView,
}: {
  /** Stable per pane and tab, so the marker continues from where it was. */
  motionId: string;
  view: TerminalTabView;
  onSetView: (view: TerminalTabView) => void;
}) {
  return (
    <ControlTray label="Chat or terminal" motionId={motionId} className="terminal-view-toggle">
      {VIEWS.map(({ view: choice, label, Icon }) => (
        <Tooltip key={choice}>
          <TooltipTrigger asChild>
            <button
              type="button"
              data-tray-slot
              data-terminal-view={choice}
              aria-label={label}
              aria-current={choice === view ? 'page' : undefined}
              // The chip is draggable and promotes on double-click; this is neither.
              onPointerDown={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                if (choice !== view) onSetView(choice);
              }}
            >
              <Icon className="size-3" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" collisionPadding={8}>
            {label}
          </TooltipContent>
        </Tooltip>
      ))}
    </ControlTray>
  );
}
