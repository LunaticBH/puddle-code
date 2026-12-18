import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import {
  Bot,
  FolderOpen,
  Moon,
  MonitorCog,
  Plus,
  Power,
  RefreshCw,
  Search,
  Settings,
  Sun,
  TerminalSquare,
  UserRound,
} from 'lucide-react';
import type { AgentTerminalKind } from '@puddle/shared';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '../../components/ui/command';
import { applyTheme } from '../../lib/appearance/theme';
import { triggerConnectionRefresh } from '../../lib/transport/frontend-refresh';
import { registerCommandPalette } from '../../lib/navigation/command-palette';
import {
  formatBinding,
  PROJECT_HOTKEY_ACTIONS,
  registerHotkey,
  useHotkeyBindings,
} from '../../lib/navigation/hotkeys';
import { openSettings } from '../../lib/navigation/hash-route';
import { openPath } from '../../lib/navigation/path-open';
import { useProfileSettings, useProjects, useSessions } from '../../lib/queries/queries';
import { collectCommands, type PaletteCommand } from './commands';
import { useCurrentProfileId, profileStore } from '../profile/profile-store';
import { useSessionTitleRenderer } from '../profile/use-session-title';
import { orderByDrag } from '../workspace/sessions/session-order';
import { openShutdown } from '../host-shutdown/dialog-store';
import { useShutdownOffered } from '../host-shutdown/queries';
import { usePastChatsOffered } from '../past-chats/archive/use-availability';
import { openableHits, type HitDestination } from '../past-chats/search/open-hit';
import { searchKeyAction } from '../past-chats/search/search-keys';
import { SEARCH_LINES } from '../past-chats/search/search-text';
import { useHistorySearch } from '../past-chats/search/use-history-search';
import { PaletteSearch } from './PaletteSearch';
import { openPalettePath } from './path-submit';
import { useActiveDescendant } from './use-active-descendant';

type PaletteMode = 'commands' | 'path' | 'search';

/** ⌘K palette: switch project/session, new project/agent/terminal, theme, settings (Phase 2). */
export function CommandPalette({
  onNewSession,
  onNewProject,
}: {
  /** Opens the new-session modal; `kind` picks agent (default) or terminal. */
  onNewSession?: (opts?: { kind?: AgentTerminalKind }) => void;
  onNewProject?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<PaletteMode>('commands');
  const [input, setInput] = useState('');
  const inputRef = useRef(input);
  inputRef.current = input;
  const [pathError, setPathError] = useState<string | null>(null);
  const [openingPath, setOpeningPath] = useState(false);
  const navigate = useNavigate();
  const params = useParams();
  const profileId = useCurrentProfileId();
  const projectId = params['id'];
  const projects = useProjects(profileId ?? undefined);
  const profileSettings = useProfileSettings(profileId ?? undefined);
  const sessions = useSessions(projectId);
  const renderTitle = useSessionTitleRenderer();
  const bindings = useHotkeyBindings();
  const shutdownOffered = useShutdownOffered();
  const pastChats = usePastChatsOffered();
  const searchIdPrefix = useId();
  // Past-chat search (memory and history M11b): a controller only while the
  // palette is open in search mode, so the render that closes the palette or
  // leaves the mode disposes it.
  const { controller, snapshot } = useHistorySearch({
    profileId,
    scope: 'all',
    project: null,
    enabled: open && mode === 'search',
  });
  // A new controller continues the shown text. Keyed on the controller only:
  // with the text it would search on every keystroke.
  useLayoutEffect(() => {
    controller?.setQuery(inputRef.current);
  }, [controller]);

  // The ⌘K binding is the `palette.toggle` hotkey (customisable, SPEC §11).
  useEffect(() => registerHotkey('palette.toggle', () => setOpen((o) => !o)), []);

  // Let any affordance (e.g. an empty pane's ⌘K button) open this one palette.
  useEffect(() => registerCommandPalette(() => setOpen(true)), []);

  // Every close returns to the ordinary command list, whether it came from a
  // successful open, Escape, the backdrop, or the palette hotkey.
  // Each close starts a new generation in the commit that closes, so a path
  // still opening from before it can never close or mark a later palette.
  const openGeneration = useRef(0);
  useLayoutEffect(() => {
    if (!open) openGeneration.current += 1;
  }, [open]);
  useEffect(() => {
    if (open) return;
    setMode('commands');
    setInput('');
    setPathError(null);
    setOpeningPath(false);
  }, [open]);

  const commands = useMemo(() => {
    const items: PaletteCommand[] = [];
    const orderedProjects = orderByDrag(
      (projects.data ?? []).filter((project) => !project.archived),
      profileSettings.data?.projectOrder ?? [],
    );
    for (const [index, project] of orderedProjects.entries()) {
      const action = PROJECT_HOTKEY_ACTIONS[index];
      items.push({
        id: `project-${project.id}`,
        group: 'Projects',
        label: project.name,
        icon: FolderOpen,
        keywords: 'switch project open',
        shortcut: action ? formatBinding(bindings[action.id] ?? '') : undefined,
        run: () => void navigate(`/project/${project.id}`),
      });
    }
    for (const session of sessions.data ?? []) {
      if (session.status === 'archived') continue;
      items.push({
        id: `session-${session.id}`,
        group: 'Sessions',
        label: renderTitle(session),
        icon: TerminalSquare,
        keywords: `switch session ${session.branch}`,
        run: () => void navigate(`/project/${session.project_id}/session/${session.id}`),
      });
    }
    if (projectId !== undefined && onNewSession) {
      items.push(
        {
          id: 'new-agent',
          group: 'Actions',
          label: 'New agent',
          icon: Bot,
          keywords: 'new agent create start session',
          run: () => onNewSession(),
        },
        {
          id: 'new-terminal',
          group: 'Actions',
          label: 'New terminal',
          icon: TerminalSquare,
          keywords: 'new terminal create start shell session',
          run: () => onNewSession({ kind: 'terminal' }),
        },
      );
    }
    if (projectId !== undefined) {
      items.push({
        id: 'open-path',
        group: 'Actions',
        label: 'Open path',
        icon: FolderOpen,
        keywords: 'open path file directory folder editor tree browse absolute relative home',
        closeOnRun: false,
        run: () => {
          setInput('');
          setPathError(null);
          setMode('path');
        },
      });
    }
    if (pastChats.search && profileId) {
      items.push({
        id: 'search-past-chats',
        group: 'Actions',
        label: SEARCH_LINES.paletteCommand,
        icon: Search,
        keywords: 'search past chats messages history find conversation',
        closeOnRun: false,
        run: () => {
          setInput('');
          setPathError(null);
          setMode('search');
        },
      });
    }
    if (onNewProject) {
      items.push({
        id: 'new-project',
        group: 'Actions',
        label: 'New project',
        icon: Plus,
        keywords: 'new project open create repository repo workspace',
        run: onNewProject,
      });
    }
    items.push(
      {
        id: 'theme-dark',
        group: 'Theme',
        label: 'Switch theme: dark',
        icon: Moon,
        keywords: 'switch theme dark appearance',
        run: () => void applyTheme('dark'),
      },
      {
        id: 'theme-light',
        group: 'Theme',
        label: 'Switch theme: light',
        icon: Sun,
        keywords: 'switch theme light appearance',
        run: () => void applyTheme('light'),
      },
      {
        id: 'theme-system',
        group: 'Theme',
        label: 'Switch theme: system',
        icon: MonitorCog,
        keywords: 'switch theme system appearance',
        run: () => void applyTheme('system'),
      },
      {
        id: 'open-settings',
        group: 'Actions',
        label: 'Settings',
        icon: Settings,
        keywords: 'open settings preferences options configure',
        run: () => openSettings(),
      },
      {
        id: 'switch-profile',
        group: 'Actions',
        label: 'Switch profile',
        icon: UserRound,
        keywords: 'switch profile identity user change',
        run: () => profileStore.set(null),
      },
      {
        id: 'refresh-connection',
        group: 'Actions',
        label: 'Refresh connection',
        icon: RefreshCw,
        keywords: 'refresh connection reconnect restart frontend tunnel ssh daemon',
        run: () => triggerConnectionRefresh(),
      },
    );
    if (shutdownOffered)
      items.push({
        id: 'shutdown',
        group: 'Actions',
        label: 'Shut down Puddle…',
        icon: Power,
        keywords: 'shut down stop daemon sessions host power off quit',
        run: openShutdown,
      });
    return [...items, ...collectCommands()];
    // `open`: registered sources describe the current moment (the focused
    // tab's chat or terminal view), so they are asked again on every open.
  }, [
    open,
    bindings,
    projects.data,
    profileSettings.data?.projectOrder,
    sessions.data,
    projectId,
    navigate,
    onNewSession,
    onNewProject,
    renderTitle,
    shutdownOffered,
    pastChats.search,
    profileId,
  ]);

  const groups = useMemo(() => {
    const byGroup = new Map<string, PaletteCommand[]>();
    for (const command of commands) {
      const list = byGroup.get(command.group) ?? [];
      list.push(command);
      byGroup.set(command.group, list);
    }
    return [...byGroup.entries()];
  }, [commands]);

  const submitPath = async () => {
    const path = input.trim();
    if (path === '' || openingPath) return;
    const generation = openGeneration.current;
    setOpeningPath(true);
    setPathError(null);
    const outcome = await openPalettePath(
      openPath,
      path,
      () => openGeneration.current === generation,
    );
    // A palette closed while the path opened was reset on close, and may be open again.
    if (outcome.kind === 'stale') return;
    if (outcome.kind === 'opened') setOpen(false);
    else setPathError(outcome.message);
    setOpeningPath(false);
  };

  const hits = mode === 'search' ? openableHits(snapshot.reply, pastChats.links) : [];
  // The input names the active hit in search mode (M11c). cmdk owns it otherwise.
  const inputElement = useRef<HTMLInputElement | null>(null);
  useActiveDescendant(
    inputElement,
    mode === 'search',
    snapshot.active ? `${searchIdPrefix}-hit-${snapshot.active.index}` : null,
  );
  const openHit = (destination: HitDestination) => {
    // Focus leaves the input at once, so the chat's reveal can take it while the
    // palette fades out.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setOpen(false);
    void navigate(destination.path, destination.state ? { state: destination.state } : undefined);
  };

  return (
    <CommandDialog
      open={open}
      onOpenChange={setOpen}
      // Radix hears Escape before the input does: path and search mode return to
      // the command list, and the command list closes the palette.
      onEscapeKeyDown={(event) => {
        if (mode === 'commands' || openingPath) return;
        event.preventDefault();
        setMode('commands');
        setInput('');
        setPathError(null);
      }}
    >
      <CommandInput
        ref={inputElement}
        value={input}
        onValueChange={(value) => {
          setInput(value);
          setPathError(null);
          if (mode === 'search') controller?.setQuery(value);
        }}
        placeholder={
          mode === 'path'
            ? 'Enter a path…'
            : mode === 'search'
              ? SEARCH_LINES.palettePlaceholder
              : 'Type a command or search…'
        }
        onKeyDown={(event) => {
          if (mode === 'path') {
            if (event.key === 'Enter') {
              event.preventDefault();
              event.stopPropagation();
              void submitPath();
            }
            return;
          }
          if (mode !== 'search' || event.nativeEvent.isComposing) return;
          // The caret moves as in any field: cmdk's root would take these.
          if (event.key === 'Home' || event.key === 'End') {
            event.stopPropagation();
            return;
          }
          const active = snapshot.active;
          const action = searchKeyAction(event.key, {
            active: active?.index ?? null,
            count: hits.length,
          });
          // Escape is the dialog's: it returns to the command list.
          if (!action || action.kind === 'clear-active') return;
          event.preventDefault();
          event.stopPropagation();
          if (action.kind === 'move') controller?.moveActive(action.delta, hits.length);
          else if (active) {
            const entry = hits[active.index];
            if (entry) openHit(entry.destination);
          }
        }}
      />
      {mode === 'search' ? (
        <CommandList>
          <PaletteSearch
            text={input}
            controller={controller}
            snapshot={snapshot}
            links={pastChats.links}
            idPrefix={searchIdPrefix}
            onOpen={openHit}
          />
        </CommandList>
      ) : mode === 'path' ? (
        <CommandList>
          <div className="px-3 py-3 text-xs text-fg-muted">
            <p>
              Relative paths start from the bound worktree or project. Absolute and ~ paths work
              too.
            </p>
            <p className={pathError ? 'mt-2 text-danger' : 'mt-2'} aria-live="polite">
              {pathError ?? (openingPath ? 'Opening…' : 'Press Enter to open.')}
            </p>
          </div>
        </CommandList>
      ) : (
        <CommandList>
          <CommandEmpty>Nothing matches.</CommandEmpty>
          {groups.map(([group, items]) => (
            <CommandGroup key={group} heading={group}>
              {items.map((command) => {
                const Icon = command.icon;
                return (
                  <CommandItem
                    key={command.id}
                    value={`${command.label} ${command.keywords ?? ''}`}
                    onSelect={() => {
                      if (command.closeOnRun !== false) setOpen(false);
                      command.run();
                    }}
                  >
                    {Icon && <Icon />}
                    {command.label}
                    {command.shortcut && <CommandShortcut>{command.shortcut}</CommandShortcut>}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          ))}
        </CommandList>
      )}
    </CommandDialog>
  );
}
