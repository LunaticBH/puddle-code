import { Files, FolderGit2, GitCompareArrows, Search, SquareTerminal } from 'lucide-react';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '../../components/ui/context-menu';
import { ContentMotion } from '../../components/ui/content-motion';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../components/ui/tooltip';
import {
  SIDEBAR_POSITIONS,
  dockTooltipSide,
  isHorizontalDock,
  type SidebarPosition,
  type SidebarAlignment,
} from '../../lib/settings/client-settings';
import { useRef, type ReactNode } from 'react';
import { Group, Panel, Separator, type Layout } from 'react-resizable-panels';
import type { NavigatorMode } from './sidebar/NavigatorSidebar';
import { withArtifactsTool } from '../artifacts/canvas-tool';
import { CanvasRail } from './CanvasRail';
import type { SessionStatusBarProps } from './sessions/sidebar/SessionStatusBar';
import './tool-canvas.css';

const tools = [
  { key: 'files', name: 'Files', icon: Files },
  { key: 'search', name: 'Search', icon: Search },
  { key: 'changes', name: 'Changes', icon: GitCompareArrows },
  { key: 'worktrees', name: 'Worktrees', icon: FolderGit2 },
  { key: 'sessions', name: 'Sessions', icon: SquareTerminal },
] as const;

export function ToolCanvas({
  tool,
  artifactsOffered = false,
  position,
  alignment,
  status,
  onMove,
  onSelect,
  onSearchSessions,
  sessionActions,
  onResize,
  defaultLayout,
  editor,
  children,
}: {
  tool: NavigatorMode | 'sessions' | null;
  /** Adds the fork's Artifacts tool where the project offers it. */
  artifactsOffered?: boolean;
  position: SidebarPosition;
  alignment: SidebarAlignment;
  status?: SessionStatusBarProps;
  onMove: (position: SidebarPosition) => void;
  onSelect: (tool: NavigatorMode | 'sessions' | null) => void;
  onSearchSessions: () => void;
  sessionActions: ReactNode;
  defaultLayout?: Layout;
  onResize: (layout: Layout) => void;
  editor: ReactNode;
  children: ReactNode;
}) {
  const focusSessionSearchOnClose = useRef(false);
  const shown = withArtifactsTool(tools, artifactsOffered);
  const selected = tool && shown.find((item) => item.key === tool);
  const horizontal = isHorizontalDock(position);
  const editorPanel = (
    <Panel
      key="editor"
      id={horizontal ? 'canvas-editor-height' : 'canvas-editor-width'}
      minSize={horizontal ? 160 : 300}
    >
      <div data-sidebar-main className="canvas-source">
        {editor}
      </div>
    </Panel>
  );
  const toolPanel = selected && (
    <Panel
      key="tool"
      id={horizontal ? 'canvas-tool-height' : 'canvas-tool-width'}
      defaultSize="28%"
      minSize={horizontal ? 140 : 205}
      maxSize="60%"
    >
      <section
        className={
          selected.key === 'sessions'
            ? 'canvas-tool canvas-session-islands'
            : 'canvas-tool workspace-surface workspace-panel'
        }
        aria-label={selected.name + ' tool'}
      >
        <ContentMotion className="canvas-tool-body" motionKey={selected.name}>
          {children}
        </ContentMotion>
      </section>
    </Panel>
  );
  const separator = selected && (
    <Separator
      key="separator"
      className={horizontal ? 'workspace-divider-horizontal' : 'workspace-divider-vertical'}
    />
  );
  return (
    <section className="tool-canvas" aria-label="Editor canvas" data-dock={position}>
      <CanvasRail
        position={position}
        alignment={alignment}
        status={status}
        actions={sessionActions}
        selectors={
          <div
            className="canvas-tool-selectors"
            data-wallpaper-ink={alignment === 'stretch' ? '' : undefined}
          >
            {shown.map(({ key, name, icon: Icon }) => (
              <Tooltip key={name}>
                <ContextMenu>
                  <ContextMenuTrigger asChild disabled={key !== tool}>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label={'Show ' + name.toLowerCase()}
                        aria-pressed={key === tool}
                        onClick={() => onSelect(key === tool ? null : key)}
                      >
                        <Icon aria-hidden="true" />
                      </button>
                    </TooltipTrigger>
                  </ContextMenuTrigger>
                  <ContextMenuContent
                    onCloseAutoFocus={(event) => {
                      if (key !== 'sessions' || !focusSessionSearchOnClose.current) return;
                      event.preventDefault();
                      focusSessionSearchOnClose.current = false;
                      onSearchSessions();
                    }}
                  >
                    {key === 'sessions' && (
                      <ContextMenuItem onSelect={() => (focusSessionSearchOnClose.current = true)}>
                        Search sessions
                      </ContextMenuItem>
                    )}
                    {SIDEBAR_POSITIONS.filter((side) => side !== position).map((side) => (
                      <ContextMenuItem key={side} onSelect={() => onMove(side)}>
                        Move sidebar to {side}
                      </ContextMenuItem>
                    ))}
                  </ContextMenuContent>
                </ContextMenu>
                <TooltipContent side={dockTooltipSide(position)}>{name}</TooltipContent>
              </Tooltip>
            ))}
          </div>
        }
      />
      <Group
        className="canvas-group"
        orientation={horizontal ? 'vertical' : 'horizontal'}
        defaultLayout={defaultLayout}
        onLayoutChanged={selected ? onResize : undefined}
      >
        {position === 'left' || position === 'top'
          ? [toolPanel, separator, editorPanel]
          : [editorPanel, separator, toolPanel]}
      </Group>
    </section>
  );
}
