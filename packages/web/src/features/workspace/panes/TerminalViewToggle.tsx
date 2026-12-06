import type { TerminalTabView } from '@puddle/shared';
import { ControlTray } from '../../../components/ui/control-tray';

const VIEWS: { view: TerminalTabView; label: string }[] = [
  { view: 'chat', label: 'Chat' },
  { view: 'terminal', label: 'Terminal' },
];

/**
 * The one switch between an agent tab's chat and its terminal (chat-mode C7,
 * SPEC §8). Two labelled positions in the tab's own controls tray; the
 * selection slides between them through the shared tray marker, and reduced
 * motion makes it change in place. There is deliberately no second toggle in
 * the chat and no floating action over the terminal (HUMANS.md: related
 * actions share one tray, no duplicate state indicators).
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
      {VIEWS.map((choice) => (
        <button
          key={choice.view}
          type="button"
          data-tray-slot
          data-terminal-view={choice.view}
          aria-current={choice.view === view ? 'page' : undefined}
          // The chip is draggable and promotes on double-click; this is neither.
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            if (choice.view !== view) onSetView(choice.view);
          }}
        >
          {choice.label}
        </button>
      ))}
    </ControlTray>
  );
}
