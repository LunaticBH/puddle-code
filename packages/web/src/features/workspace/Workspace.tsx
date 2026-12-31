import { ToolCanvas } from './ToolCanvas';
import { NewHuddleDialog } from '../huddle/documents/NewHuddleDialog';
import { huddleSourcePaths } from '@puddle/shared';
import { useHuddleSupported } from '../huddle/documents/queries';
import { ContentMotion } from '../../components/ui/content-motion';
import { TrayMotionProvider } from '../../components/ui/tray-motion';
import { animateSidebar } from './layout/animate-sidebar';
import { useAcceptWindowTransfer } from '../windows/transfers/use-window-transfer';
import { useArrangementReady } from '../windows/arrangements/use-arrangement-ready';
import { desktopProjectLayoutMode } from '../windows/use-desktop-state';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import type { Layout } from 'react-resizable-panels';
import {
  UNTITLED_SESSION,
  type Session,
  type AgentTerminalKind,
  type TabRef,
  type TerminalTabView,
} from '@puddle/shared';
import { useWorkspaceEditor } from '../editor/tabs/use-workspace-editor';
import { requestActiveTabSave } from '../editor/buffers/active-tab-save';
import { useWorkspaceDrafts } from './tabs/use-workspace-drafts';
import { usePaneClose } from '../windows/lifecycle/use-pane-close';
import {
  TabCloseRequests,
  tabCloseKey,
  useRequestEditorClose,
} from './tabs/close/TabCloseRequests';
import { useExplorerTarget } from '../explorer/use-explorer-target';
import { useWorkspaceFileNavigation } from '../explorer/use-workspace-file-navigation';
import {
  directoryTargetSupported,
  nativeConversationSyncSupported,
} from '../../lib/transport/protocol-support';
import { useWorkspaceCompilation } from '../editor/compilation/use-workspace-compilation';
import {
  dockTooltipSide,
  isHorizontalDock,
  updateClientSettings,
  useClientSettings,
} from '../../lib/settings/client-settings';
import { useSessionTitleRenderer } from '../profile/use-session-title';
import {
  useAccounts,
  useAllSessions,
  useCreateSession,
  useDaemonVersion,
  useLayouts,
  usePatchProfileSettings,
  useProfileSettings,
  useProjectDetail,
  useProjects,
  useRepos,
  refreshProjectConversations,
} from '../../lib/queries/queries';
import { mergeOrder, orderByDrag, reorderIds } from './sessions/session-order';
import { useNewSession } from '../shell/new-session-context';
import { EditorProvider } from './editor-context';
import { toast } from 'sonner';
import { toastError } from '../../lib/transport/errors';
import { wsManager } from '../../lib/transport/ws';
import { formatBinding, hotkeyBinding, registerHotkey } from '../../lib/navigation/hotkeys';
import { MessagesSquare, TerminalSquare } from 'lucide-react';
import { registerCommandSource, type PaletteCommand } from '../palette/commands';
import { toggledTerminalView } from '../chat/availability';
import { useTerminalViews } from '../chat/use-terminal-views';
import { createdSessionView, isChatProject } from '../chat/projects/chat-projects';
import { ChatProjectHomeContext, type ChatProjectHomeTarget } from '../chat/projects/home-context';
import { requestViewFocus } from '../chat/view-focus';
import { setScratchpadInsertHandler } from '../scratchpad/scratchpad-store';
import { LocalPhonePane } from '../mobile/LocalPhonePane';
import {
  phoneTabView,
  phoneTerminalView,
  phoneViewTarget,
  phoneWarmSessions,
  storedPhoneView,
} from '../mobile/phone-chat';
import { usePhoneView } from '../mobile/use-phone-view';
import { KeepAliveHost } from './keep-alive';
import { useTerminalPastChatLinks } from '../past-chats/links/use-terminal-links';
import { useWorkspaceTabs } from './tabs/use-workspace-tabs';
import { allLeaves, tabRefKey } from './layout/layout-tree';

import { projectAbbrev } from '../../lib/project-abbrev';
import { NARROW_VIEWPORT, useMediaQuery } from '../../lib/hooks/use-media-query';
import { layoutForPanels } from './layout/panel-layout';
import {
  CollapsedSidebarRail,
  NavigatorSidebar,
  normalizeSidebarMode,
  type NavigatorMode,
  type SidebarMode,
} from './sidebar/NavigatorSidebar';
import { artifactIndexTarget, useArtifactsOffered } from '../artifacts/use-artifact-index';
import { useArtifactActionsOffered } from '../artifacts/queries';
import { chooseNavigator, leaveArtifacts, useArtifactsChosen } from '../artifacts/artifacts-choice';
import {
  CreateSessionHost,
  type CreateSessionOpener,
  type CreateTarget,
} from './sessions/CreateSessionHost';
import {
  SessionStatusBar,
  type SessionStatusBarProps,
  type StatusEntry,
} from './sessions/sidebar/SessionStatusBar';
import {
  filterSessionGroups,
  sessionActivitySections,
  sessionSearchTerms,
} from './sessions/sidebar/session-presentation';
import { SessionSidebar } from './sessions/SessionSidebar';
import { SessionCreateActions } from './sessions/sidebar/controls';
import { CollapsedSessionsRail } from './sessions/sidebar/CollapsedSessionsRail';
import type { SessionGroup } from './sessions/sidebar/types';
import { useSidebarSessionSelection } from './sessions/use-sidebar-session-selection';
import { TileTree } from './layout/TileTree';
import { TilingDnd } from './layout/TilingDnd';
import { useWorkspaceLayout } from './layout/use-workspace-layout';
import { useUiState } from './use-ui-state';
import { useDocumentTitle } from '../shell/title/document-title';
import { desktopWindowContext } from '../windows/window-context';
import { ProjectRecovery } from '../windows/recovery/ProjectRecovery';
import { NativeWindowRecovery } from '../windows/recovery/NativeWindowRecovery';
import { closeRecoveredFile } from '../windows/recovery/recovery-close';
import { FileCloseScope } from './tabs/close/FileCloseScope';
import { useCurrentProfileId } from '../profile/profile-store';

/**
 * Project workspace (SPEC §8): the left tool rail selects a panel beside or below
 * the tiling area (editor + terminal tabs in `layout_tree`, driven by `useLayoutTree`). The tiling tree and the shell sizes persist PER
 * PROFILE — the shell sizes are one surface across the profile's projects — and
 * restore on open (SPEC §11); the project-based layout setting (ON by default
 * since 2026-08-04) narrows the TREE (not the shell) to per profile+project via
 * `scopeUiState`, so each project keeps its own panes. `EditorProvider` lets the explorer and
 * terminal links open files without prop-drilling; Monaco/xterm stay behind
 * lazy chunks (`KeepAliveHost` + the pane bodies).
 */
export function Workspace() {
  return (
    <TrayMotionProvider>
      <EditorProvider>
        <TabCloseRequests>
          <WorkspaceInner />
        </TabCloseRequests>
      </EditorProvider>
    </TrayMotionProvider>
  );
}

function WorkspaceInner() {
  const requestEditorClose = useRequestEditorClose();
  const windowIdentity = desktopWindowContext()?.identity;
  const selectedProfileId = useCurrentProfileId();
  const paneWindow = windowIdentity?.kind === 'pane';
  const detachedWindow = windowIdentity !== undefined && windowIdentity.kind !== 'host';
  const params = useParams();
  const navigate = useNavigate();
  const createSession = useCreateSession();
  const projectId = params['id'] ?? '';
  const validProject = /^[0-9a-f]{10}$/.test(projectId);
  const activeSessionId = params['sid'] ?? null;
  // The detail query keeps the PREVIOUS project's data while the next one is in
  // flight, so a project switch never unmounts this component (open terminals
  // keep their viewport, and a sidebar double-click is not yanked out from under
  // the second click). `projectDetail` is therefore the id-checked handle —
  // undefined until THIS project's own detail has landed — and everything that
  // must be about this project reads it. The stale row is still good for the
  // PROFILE, which a within-profile switch does not change.
  const detail = useProjectDetail(validProject ? projectId : undefined);
  const projectDetail = detail.data?.project.id === projectId ? detail.data : undefined;
  const accountsQuery = useAccounts(detail.data?.project.profile_id);
  const accounts = accountsQuery.data ?? [];
  const renderTitle = useSessionTitleRenderer();
  const daemonVersion = useDaemonVersion();
  const daemonProtocol = daemonVersion.data?.protocol;

  // Profile-keyed (SPEC §11): the layout tree is shared across projects, so the
  // tiling area needs every session it may hold a tab for — whatever the
  // project — for labels, status dots, and restore-time pruning.
  const baseUiState = useUiState();
  const allSessions = useAllSessions();
  // This project's sessions: its detail's list, or the all-sessions list
  // filtered — which is already in hand when the URL changes, so the navigators
  // never blink through an empty project while the detail is in flight.
  const sessions = useMemo(
    () =>
      projectDetail?.sessions ?? allSessions.data?.filter((s) => s.project_id === projectId) ?? [],
    [projectDetail, allSessions.data, projectId],
  );
  const tabSessions = allSessions.data ?? sessions;
  // Links to past chats in the terminals (memory and history M10e): one opener
  // for every terminal this workspace keeps, reading the sessions through a ref.
  const tabSessionsRef = useRef(tabSessions);
  tabSessionsRef.current = tabSessions;
  const projectOfSession = useCallback(
    (session: string) =>
      tabSessionsRef.current.find((candidate) => candidate.id === session)?.project_id ?? null,
    [],
  );
  const openPastChatLink = useTerminalPastChatLinks(projectOfSession);
  // What each agent tab shows, chat or terminal (chat-mode C7): one decision
  // for the panes, the warm terminal set, the hotkey and the palette.
  const terminalViews = useTerminalViews(tabSessions);

  // Project-based layout (SPEC §11, client setting): the centre editor keeps a
  // layout per project instead of one profile-wide surface. Scoping waits for
  // the snapshot to say `layout_mode: 'project'` — the transition effect below
  // converts it — so a snapshot mid-transition is never read through the wrong
  // keys. Everything downstream uses the scoped handle; only the transition
  // and slice-prune effects reach for the base one.
  const clientSettingsNow = useClientSettings();
  const projectMode =
    !detachedWindow &&
    (desktopProjectLayoutMode(clientSettingsNow.projectBasedLayout) ??
      clientSettingsNow.projectBasedLayout);
  // Session list scope is independent of the editor layout mode (SPEC §12).
  const showAllSessions = clientSettingsNow.showAllProjectSessions;
  const profileId =
    projectDetail?.project.profile_id ??
    (windowIdentity && windowIdentity.kind !== 'host'
      ? windowIdentity.profileId
      : windowIdentity
        ? (selectedProfileId ?? undefined)
        : detail.data?.project.profile_id);
  const profileProjects = useProjects(profileId);
  const profileSettings = useProfileSettings(profileId);
  const patchProfileSettings = usePatchProfileSettings(profileId ?? '');
  // THIS project's row: from its own detail once that lands, else from the
  // profile's project list — which already holds every project, so a switch
  // inside the profile knows the name, repo, and abbreviation at once and the
  // gate below never blanks for it. Only a cross-profile jump has neither.
  const project = projectDetail?.project ?? profileProjects.data?.find((p) => p.id === projectId);
  // The profile's live projects in sidebar order (the homescreen's
  // projectOrder) — the base for the session groups and for header drags.
  const orderedProjects = useMemo(() => {
    const projectRows = profileProjects.data ?? (project ? [project] : []);
    return orderByDrag(
      projectRows.filter((p) => !p.archived),
      profileSettings.data?.projectOrder ?? [],
    );
  }, [profileProjects.data, project, profileSettings.data]);
  const {
    uiState,
    projectScoped,
    scopeKey,
    layout,
    parkedSessions,
    chunksReady,
    focusLeaf,
    claimScrollDriver,
    scrollDriverLeafId,
  } = useWorkspaceLayout(baseUiState, {
    projectId,
    projectMode,
    sessions: allSessions.data,
    projects: profileProjects.data,
    orderedProjects,
  });
  useAcceptWindowTransfer(profileId, chunksReady && uiState.loaded);
  const contentReady =
    chunksReady && uiState.loaded && (!!project || (!!windowIdentity && !!detail.error));
  useArrangementReady(profileId, contentReady);
  // Registered once the panes can answer a close review (M10b review): a pane
  // window returning from past chats to close waits for this.
  usePaneClose(profileId ?? null, contentReady);
  const sessionGroups = useMemo<SessionGroup[]>(() => {
    const active = (s: Session) => s.status !== 'archived';
    const all = allSessions.data ?? sessions;
    const listedProjects = showAllSessions
      ? orderedProjects
      : orderedProjects.filter((p) => p.id === projectId);
    return listedProjects.map((p) => ({
      projectId: p.id,
      name: p.name,
      abbrev: projectAbbrev(p),
      colour: p.colour,
      kind: p.kind,
      repoId: p.repo_id,
      // Each group applies the same saved order the single-project view uses
      // (untracked sessions float to the top of their group, newest-first).
      sessions: orderByDrag(
        all.filter((s) => s.project_id === p.id && active(s)),
        uiState.snapshot.session_order,
      ),
    }));
  }, [
    showAllSessions,
    sessions,
    projectId,
    uiState.snapshot.session_order,
    orderedProjects,
    allSessions.data,
  ]);
  // A sidebar project-header drag persists into the SAME projectOrder the
  // homescreen cards drag (SPEC §11) — one source of truth for project order.
  // dragover fires continuously, so identical orders never re-persist.
  const moveProject = useCallback(
    (dragId: string, beforeId: string) => {
      const ids = orderedProjects.map((p) => p.id);
      const next = reorderIds(ids, dragId, beforeId);
      if (next.some((id, i) => id !== ids[i])) patchProfileSettings.mutate({ projectOrder: next });
    },
    [orderedProjects, patchProfileSettings],
  );
  // The archived disclosure, NEWEST CONVERSATION FIRST — by the very timestamp
  // its rows show (last activity, falling back to when it was created), so the
  // order you read is the order the list is in. Unlike the live groups it takes
  // no saved drag order: nothing is dragged in here, and "what was I last doing"
  // is the only question the list answers.
  //
  // A PROJECT-BASED layout never reaches past its own project (SPEC §12): the
  // whole point of that mode is that the window is about one project, and a
  // stranger's archived session offers nothing to do here. Profile-based layouts
  // keep the cross-project list, grouped in the sidebar's project order, when the
  // "all projects' sessions" client setting asks for it.
  const archivedSessions = useMemo(() => {
    const recency = (s: Session) => Date.parse(s.last_activity_at ?? s.created_at) || 0;
    const newestFirst = (rows: Session[]) => rows.sort((a, b) => recency(b) - recency(a));
    const archived = (s: Session) => s.status === 'archived';
    if (projectScoped || !showAllSessions) return newestFirst(sessions.filter(archived));
    const all = allSessions.data ?? sessions;
    return orderedProjects.flatMap((p) =>
      newestFirst(all.filter((s) => s.project_id === p.id && archived(s))),
    );
  }, [showAllSessions, projectScoped, sessions, allSessions.data, orderedProjects]);

  const compilation = useWorkspaceCompilation({
    layout,
    scopeKey,
    projectId,
    profileId,
    sessions: tabSessions,
    protocol: daemonProtocol,
  });
  // `useUiState` returns a fresh handle object every render, so effects must
  // reach it through a ref — listing `uiState` in a dependency array would fire
  // the effect on EVERY render, not only when its real inputs change.
  const uiStateRef = useRef(uiState);
  uiStateRef.current = uiState;
  // Reorder-persist, shared by the expanded sidebar and the collapsed rail:
  // merge so a single-project reorder never forgets hidden projects' sessions.
  const persistReorder = useCallback(
    (ids: string[]) =>
      uiStateRef.current.update({
        session_order: mergeOrder(ids, uiStateRef.current.snapshot.session_order),
      }),
    [],
  );
  // Narrow (phone) layout, SPEC §12: the sidebars leave the panel row and
  // open as overlays from their rails. Overlay visibility is LOCAL state, not
  // ui_state — the persisted collapse flags belong to the desktop layout, and
  // a phone visit must not clobber them (ui_state is shared per profile).
  const narrowViewport = useMediaQuery(NARROW_VIEWPORT);
  const isNarrow = !paneWindow && narrowViewport;
  const allProjectsView = !projectMode && !detachedWindow && !isNarrow;
  const namedLayoutId = allProjectsView ? uiState.snapshot.layout_ref : null;
  const savedLayouts = useLayouts(namedLayoutId != null ? profileId : undefined, undefined);
  const workspaceName = allProjectsView
    ? savedLayouts.data?.find((saved) => saved.id === namedLayoutId && saved.scope === 'profile')
        ?.name
    : project?.name;
  useDocumentTitle('page', workspaceName ?? 'Editor');
  const isNarrowRef = useRef(isNarrow);
  isNarrowRef.current = isNarrow;
  const [narrowNav, setNarrowNav] = useState(false);
  const [narrowSessions, setNarrowSessions] = useState(false);
  // The create dialogue's open state lives in CreateSessionHost, so opening it renders
  // only the dialogue (roadmap responsiveness L5). Where it lands its session defaults to
  // the current project; a project-header context menu retargets it (SPEC §12) via
  // `openCreateIn`.
  const createOpener = useRef<CreateSessionOpener>(null);
  const openCreate = useCallback((kind: AgentTerminalKind = 'agent', target?: CreateTarget) => {
    createOpener.current?.open(kind, target);
  }, []);
  // "New agent/terminal in this project" from a project header's right-click:
  // the SAME create dialogue, seeded with that project instead of the current.
  const openCreateIn = useCallback(
    (kind: AgentTerminalKind, pid: string) => {
      const p = orderedProjects.find((x) => x.id === pid);
      openCreate(kind, p ? { projectId: p.id, repoId: p.repo_id } : undefined);
    },
    [orderedProjects, openCreate],
  );
  const { setHandler } = useNewSession();
  const huddleSupported = useHuddleSupported();
  const [huddleTarget, setHuddleTarget] = useState<{ project: string; repo: number } | null>(null);

  // A frontend transition schedules one coalesced native-store refresh. The
  // project renders from its normal cache while discovery runs in the daemon;
  // `sessions-changed` invalidates the catalogue only when rows actually move.
  useEffect(() => {
    if (!validProject || !nativeConversationSyncSupported(daemonProtocol)) return;
    void refreshProjectConversations(projectId).catch(() => undefined);
  }, [daemonProtocol, projectId, validProject]);

  const {
    openFile,
    openEditorTab,
    reveal,
    revealPreviewSource,
    revealCompiledSource,
    renameFileTab,
  } = useWorkspaceEditor({
    layout,
    baseUiState,
    claimScrollDriver,
    onOpen: () => {
      if (isNarrowRef.current) setNarrowNav(false);
    },
  });

  // Explorer clicks: a single click opens an ephemeral preview tab; a double
  // click opens (or promotes to) a permanent one.
  const openTreeFile = useCallback(
    (sessionId: string, path: string, opts?: { preview?: boolean }) =>
      openFile(sessionId, path, undefined, { preview: opts?.preview ?? true }),
    [openFile],
  );
  // "Open terminal in directory" from the file tree's context menu: a terminal
  // session joining the SAME worktree, whose shell simply starts in the folder
  // that was right-clicked (SPEC §8). It belongs to the worktree like any other
  // terminal — only the initial cwd differs.
  const openTerminalIn = useCallback(
    (sessionId: string, dir: string) => {
      const owner = sessions.find((s) => s.id === sessionId);
      if (!owner) return;
      createSession.mutate(
        {
          project_id: owner.project_id,
          kind: 'terminal',
          separate_branch: false,
          separate_worktree: false,
          join_worktree: owner.worktree_path,
          cwd: dir,
        },
        {
          onSuccess: (t) => void navigate(`/project/${t.project_id}/session/${t.id}`),
          onError: (e) => toastError(e),
        },
      );
    },
    [sessions, createSession, navigate],
  );
  const promoteTab = useCallback((ref: TabRef) => layout.promote(ref), [layout]);
  // Files opened from the explorer's parent-directory browse: a read-only
  // `external` tab carrying its browse root (SPEC §8). Preview by default,
  // like tree clicks.
  const openExternalFile = useCallback(
    (sessionId: string, path: string, root: string, opts?: { preview?: boolean }) =>
      openEditorTab({ kind: 'external', session: sessionId, path, root }, undefined, {
        preview: opts?.preview ?? true,
      }),
    [openEditorTab],
  );

  // The ⌘K palette, top bar, and profile panel reuse this modal; an account
  // id seeds the picker (profile panel → session on a chosen account).
  useEffect(() => {
    setHandler((opts) => {
      if (opts?.kind === 'huddle') {
        if (huddleSupported && opts.target)
          setHuddleTarget({ project: opts.target.projectId, repo: opts.target.repoId });
        return;
      }
      createOpener.current?.open(opts?.kind ?? 'agent', opts?.target, opts?.accountId);
    });
    return () => setHandler(null);
  }, [setHandler, huddleSupported]);

  // The whole left sidebar binds to one worktree: the pinned session if any,
  // otherwise the FOCUSED pane's active tab — every tab carries the worktree
  // it was opened from (a file tab its `session`, a terminal its own), so
  // Files, Changes, and Search follow whichever tab you are working in; the
  // URL-bound session is only the fallback for an empty pane (SPEC §8,
  // pin-across-tabs). Resolved against the full session list so cross-project
  // tabs and profile-wide pins bind while you visit another project.
  const focusedRef =
    layout.focusedLeaf.tabs.find((t) => tabRefKey(t) === layout.focusedLeaf.activeKey) ?? null;
  const rawFocusedSession =
    focusedRef === null
      ? null
      : focusedRef.type !== 'editor'
        ? focusedRef.session
        : focusedRef.tab.session;
  // An untitled tab binds to nothing (nil-uuid session) — fall through to the
  // URL-bound session rather than looking up a session that cannot exist.
  const focusedTabSession = rawFocusedSession === UNTITLED_SESSION ? null : rawFocusedSession;
  // …and when nothing qualifies — no session in focus, none in this project, or
  // none created yet — the sidebar binds to the PROJECT'S OWN directory rather
  // than showing four empty panels (SPEC §8, decision 2026-08-03). The daemon
  // resolves that through a directory target, so an older one keeps the empty
  // state instead of asking questions it would answer about the wrong repo.
  const repo = useRepos().data?.find((r) => r.id === project?.repo_id);
  const projectDirectory = useMemo(
    () =>
      directoryTargetSupported(daemonProtocol) && repo && project
        ? {
            path: repo.path,
            projectId: project.id,
            name: project.name,
            defaultBranch: repo.default_base_branch,
          }
        : null,
    [daemonProtocol, repo, project],
  );
  const sidebarTarget = useExplorerTarget(
    tabSessions,
    focusedTabSession ?? activeSessionId,
    uiState,
    projectDirectory,
  );
  const targetSession = sidebarTarget.session;
  const targetRoot = sidebarTarget.root;
  const drafts = useWorkspaceDrafts({
    baseUiState,
    scopeKey,
    projectId,
    targetSession,
    targetRoot,
    openEditorTab,
  });
  const {
    expectCreated,
    closeTab,
    onActivateTab,
    onCloseTab,
    onDropTab,
    reopenClosedTab,
    phoneSelection,
    phoneVisited,
    selectPhoneSession,
  } = useWorkspaceTabs({
    layout,
    uiState,
    scopeKey,
    projectScoped,
    sessions,
    allSessions: allSessions.data,
    projectReady: !!projectDetail,
    isNarrow,
    onNavigate: () => setNarrowSessions(false),
    claimScrollDriver,
    requestDiscard: drafts.requestDiscard,
    reveal: {
      versionKnown: daemonVersion.data !== undefined,
      versionFailed: daemonVersion.isError && daemonVersion.data === undefined,
      availability: terminalViews.availability,
      defaultView: terminalViews.defaultView,
    },
  });
  const sidebarSessionSelection = useSidebarSessionSelection(sessionGroups, closeTab);

  const { browseRequest, filetreeRoot, rememberFiletreeRoot, revealFileTab, openFromTerminal } =
    useWorkspaceFileNavigation({
      // Revealing a file names a navigator, so it leaves the Artifacts mode.
      uiState: {
        ...uiState,
        update: (patch) => {
          if (patch.sidebar_mode !== undefined) leaveArtifacts(`${profileId ?? ''}:${projectId}`);
          uiState.update(patch);
        },
      },
      sidebarTarget,
      tabSessions,
      openFile,
      scopeKey: `${profileId}:${projectId}:${scopeKey}`,
      isNarrow,
      showNavigator: () => setNarrowNav(true),
    });
  // The Artifacts mode (artifacts and schedules A2, D23): offered from the
  // cache alone, chosen per project for this window's life and never saved in
  // `sidebar_mode`, which keeps `files` while it shows.
  const chatProject = isChatProject(project);
  const artifactsOffered = useArtifactsOffered({
    chatProject,
    sid: targetSession?.id,
    root: targetRoot,
  });
  const artifactsTarget = artifactIndexTarget({
    chatProject,
    projectDirectory: projectDirectory?.path ?? null,
    session: targetSession,
    root: targetRoot,
  });
  // Row actions (A4) start an artifact chat: local and SSH hosts at 28.98 or later.
  const artifactActions = useArtifactActionsOffered();
  const artifactsKey = `${profileId ?? ''}:${projectId}`;
  const artifactsShown = useArtifactsChosen(artifactsKey) && artifactsOffered;
  const savedSidebarMode: SidebarMode = normalizeSidebarMode(uiState.snapshot.sidebar_mode);
  const sidebarMode: NavigatorMode = artifactsShown ? 'artifacts' : savedSidebarMode;
  /** Every navigator choice goes through here, so Artifacts is never saved. */
  const navigatorPatch = (mode: NavigatorMode): { sidebar_mode?: SidebarMode } =>
    chooseNavigator(artifactsKey, mode, uiStateRef.current.current().sidebar_mode) ?? {};
  const sidebarCollapsed = uiState.snapshot.sidebar_collapsed;
  const sessionsCollapsed = uiState.snapshot.sessions_collapsed;
  const canvasTool = !sessionsCollapsed ? 'sessions' : !sidebarCollapsed ? sidebarMode : null;
  const previouslyBelow = uiState.snapshot.layout.canvasDockBelow === true;
  const sidebarPosition =
    clientSettingsNow.sidebarPosition ?? (previouslyBelow ? 'bottom' : 'left');
  useEffect(() => {
    if (uiState.loaded && previouslyBelow && !clientSettingsNow.sidebarPosition) {
      updateClientSettings({ sidebarPosition: 'bottom' });
    }
  }, [uiState.loaded, previouslyBelow, clientSettingsNow.sidebarPosition]);
  const selectTool = (tool: NavigatorMode | 'sessions' | null) => {
    const change = () =>
      uiState.update({
        sidebar_collapsed: tool === 'sessions' || tool === null,
        sessions_collapsed: tool !== 'sessions',
        ...(tool && tool !== 'sessions' ? navigatorPatch(tool) : {}),
      });
    if (Boolean(canvasTool) !== Boolean(tool)) animateSidebar(change);
    else change();
  };
  const [sessionSearchFocusRequest, requestSessionSearchFocus] = useState(0);
  const [sessionQuery, setSessionQuery] = useState('');
  const [showArchivedSessions, setShowArchivedSessions] = useState(false);
  const [attentionExpanded, setAttentionExpanded] = useState(true);
  const [collapsedSessionProjects, setCollapsedSessionProjects] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  // Insert a Scratchpad entry into the focused terminal's stdin, wrapped in
  // bracketed-paste so a multi-line prompt lands as one paste and the agent
  // never submits on an embedded newline (SPEC §11). Only a focused *terminal*
  // tab accepts stdin; otherwise nudge the user to focus one.
  const insertPrompt = useCallback(
    (text: string) => {
      const leaf = layout.focusedLeaf;
      const ref = leaf.tabs.find((t) => tabRefKey(t) === leaf.activeKey) ?? null;
      if (!ref || ref.type !== 'terminal') {
        toast.error('Focus a terminal or agent to insert');
        return;
      }
      wsManager.write(ref.session, 'agent', `\x1b[200~${text}\x1b[201~`);
    },
    [layout],
  );
  // The top-bar Scratchpad popover pastes entries through this workspace's
  // focused terminal while it is mounted (scratchpad-store).
  useEffect(() => {
    setScratchpadInsertHandler(insertPrompt);
    return () => setScratchpadInsertHandler(null);
  }, [insertPrompt]);

  // Global hotkey handlers (SPEC §11): register stable wrappers once; each reads
  // the latest closures from a ref so re-renders don't churn the registry.
  const hkRef = useRef<Record<string, () => void>>({});
  const hkAppliesRef = useRef<Record<string, () => boolean>>({});
  // Step through the FOCUSED pane's strip, wrapping at both ends — the tab
  // cycling hotkeys (SPEC §11). It goes through `onActivateTab`, so cycling onto
  // a terminal claims the URL exactly as clicking its chip would.
  const cycleTab = (step: 1 | -1) => {
    const leaf = layout.focusedLeaf;
    if (leaf.tabs.length < 2) return;
    const at = leaf.tabs.findIndex((t) => tabRefKey(t) === leaf.activeKey);
    // No active tab (an empty-ish pane): step in from the near end.
    const next = at === -1 ? (step === 1 ? 0 : leaf.tabs.length - 1) : at + step;
    const ref = leaf.tabs[(next + leaf.tabs.length) % leaf.tabs.length];
    if (ref) onActivateTab(leaf.id, ref);
  };
  // The narrow layout's one session (SPEC §12) and what it shows, its chat or
  // its terminal (chat-mode C20). Above the loading gates: `usePhoneView` is a hook.
  const phoneSession =
    sessions.find((session) => session.id === phoneSelection)?.id ??
    sessions.find((session) => session.id === activeSessionId)?.id ??
    null;
  const phoneViewChoice = usePhoneView(phoneSession);
  const phoneTab =
    phoneSession === null
      ? undefined
      : phoneTabView(layout.tree, phoneSession, layout.focusedLeaf.id);
  const phoneAvailability =
    phoneSession === null ? 'unavailable' : terminalViews.availability(phoneSession);
  const phoneView = phoneTerminalView({
    availability: phoneAvailability,
    stored: phoneViewChoice.stored,
    tabView: phoneTab,
    defaultView: terminalViews.defaultView,
  });
  const setPhoneView = (view: TerminalTabView) =>
    // The view the session shows without a choice is stored as no choice.
    phoneViewChoice.store(
      storedPhoneView({ view, tabView: phoneTab, defaultView: terminalViews.defaultView }),
    );

  // What the chat and terminal switch acts on (chat-mode C7): the focused pane's
  // agent tab, or in the narrow layout the phone's own session, never the hidden
  // desktop tab (C20). The hotkey and the palette both use it.
  const focusedViewTarget = (): { view: TerminalTabView; toggle: () => void } | null => {
    if (isNarrow) {
      const target = phoneViewTarget({
        session: phoneSession,
        availability: phoneAvailability,
        view: phoneView,
      });
      return target && { view: target.view, toggle: () => setPhoneView(target.toggled) };
    }
    const leaf = layout.focusedLeaf;
    const ref = leaf.tabs.find((t) => tabRefKey(t) === leaf.activeKey);
    if (ref?.type !== 'terminal' || terminalViews.availability(ref.session) === 'unavailable')
      return null;
    const view = terminalViews.viewOf(ref);
    return {
      view,
      toggle: () => {
        requestViewFocus(leaf.id);
        layout.setTerminalView(leaf.id, ref, toggledTerminalView(view), terminalViews.defaultView);
      },
    };
  };
  const toggleFocusedView = () => focusedViewTarget()?.toggle();
  const paletteViewRef = useRef<() => PaletteCommand[]>(() => []);
  paletteViewRef.current = () => {
    const target = focusedViewTarget();
    if (!target) return [];
    return [
      {
        id: 'toggle-terminal-view',
        group: 'Actions',
        label: target.view === 'chat' ? 'Show terminal' : 'Show chat',
        icon: target.view === 'chat' ? TerminalSquare : MessagesSquare,
        keywords: 'chat terminal view switch toggle conversation',
        shortcut: formatBinding(hotkeyBinding('tab.toggleView')),
        run: toggleFocusedView,
      },
    ];
  };
  useEffect(() => registerCommandSource(() => paletteViewRef.current()), []);
  const openNavigator = (mode: SidebarMode) => {
    if (isNarrow) {
      uiState.update(navigatorPatch(mode));
      animateSidebar(() => setNarrowNav(true));
    } else {
      selectTool(mode);
    }
  };
  hkRef.current = {
    'tab.close': () => {
      const leaf = layout.focusedLeaf;
      const ref = leaf.tabs.find((t) => tabRefKey(t) === leaf.activeKey);
      if (ref?.type === 'editor' || ref?.type === 'huddle')
        requestEditorClose(tabCloseKey(leaf.id, tabRefKey(ref)));
      else if (ref) onCloseTab(leaf.id, ref);
    },
    'tab.reopen': reopenClosedTab,
    // The keyboard route to the strip's double-click gesture: a fresh untitled
    // draft in the focused pane (SPEC §8).
    'tab.newUntitled': () => void drafts.create(),
    'tab.next': () => cycleTab(1),
    'tab.prev': () => cycleTab(-1),
    'tab.toggleView': toggleFocusedView,
    // Save is captured by the shell before Monaco and routed through this
    // LOGICAL active tab. A draggable chip can focus this pane while the DOM
    // caret remains in another pane's Monaco; document.activeElement must not
    // decide which file is written (SPEC §8).
    'editor.save': () => {
      const session =
        focusedRef?.type === 'huddle'
          ? tabSessions.find((s) => s.id === focusedRef.session)
          : undefined;
      if (session?.huddle_id) {
        for (const path of huddleSourcePaths(session.huddle_id))
          requestActiveTabSave({ session: session.id, path });
      } else requestActiveTabSave(layout.activeEditorTab);
    },
    'editor.compile': () => {
      const tab = layout.activeEditorTab;
      if (
        tab &&
        !tab.generated_by &&
        (tab.kind === undefined || tab.kind === 'file' || tab.kind === 'external')
      ) {
        void compilation.run(layout.focusedLeaf.id, tab);
      }
    },
    'sidebar.left': () =>
      isNarrow
        ? animateSidebar(() => setNarrowNav((v) => !v))
        : selectTool(canvasTool && canvasTool !== 'sessions' ? null : sidebarMode),
    'sidebar.right': () =>
      isNarrow
        ? animateSidebar(() => setNarrowSessions((v) => !v))
        : selectTool(canvasTool === 'sessions' ? null : 'sessions'),
    'nav.files': () => openNavigator('files'),
    'nav.search': () => openNavigator('search'),
    'nav.changes': () => openNavigator('changes'),
    'nav.worktrees': () => openNavigator('worktrees'),
    'session.newAgent': () => openCreate('agent'),
    'session.newTerminal': () => openCreate('terminal'),
    // 'scratchpad.toggle' is registered by the top-bar popover (SPEC §11).
  };
  // Actions that may have nothing to act on. While one answers false its key is
  // not consumed: ⌃⌥C on a shell, a file or a text field is AltGr+C on many
  // Windows layouts, and a terminal program may want the chord itself.
  hkAppliesRef.current = {
    'tab.toggleView': () => focusedViewTarget() !== null,
  };
  useEffect(() => {
    const ids = Object.keys(hkRef.current);
    const unregs = ids.map((id) =>
      registerHotkey(
        id,
        () => hkRef.current[id]?.(),
        () => hkAppliesRef.current[id]?.() ?? true,
      ),
    );
    return () => unregs.forEach((u) => u());
  }, []);

  // Highlight the navigator entry for the focused pane's active editor tab.
  const activeTab = layout.activeEditorTab;
  const activeDiffPath =
    activeTab?.kind === 'diff' && targetSession && activeTab.session === targetSession.id
      ? activeTab.path
      : null;
  // Highlight the files-tree row whose file is the active editor tab (a legacy
  // snapshot's tab has no `kind`, meaning `file`).
  const activeFilePath =
    activeTab &&
    (activeTab.kind ?? 'file') === 'file' &&
    targetSession &&
    activeTab.session === targetSession.id
      ? activeTab.path
      : null;
  // The same highlight for the browse tree above the worktree: an `external`
  // tab's path is relative to its own root, so the row only matches when that
  // root is the one currently being browsed (the sidebar decides).
  const activeExternalTab =
    activeTab?.kind === 'external' && activeTab.root !== undefined
      ? { path: activeTab.path, root: activeTab.root }
      : null;

  // A changes / commit-file / search-result click opens its content as a
  // centre-editor tab against the BOUND worktree (openEditorTab dedupes). Under
  // a directory target the tab carries that directory as its `root`, which is
  // both what its requests send and what keys it apart from a worktree tab for
  // the same relative path (SPEC §8).
  // Every one of them opens PREVIEW by default, exactly as a files-tree click
  // does (SPEC §8): a single click on a result is a peek that the next click
  // replaces in the same slot, and a double click — on the row or on its tab —
  // pins it. `opts.preview === false` is the pin.
  type OpenOpts =
    | {
        preview?: boolean;
        root?: string;
        gitArea?: import('@puddle/shared').GitArea;
      }
    | undefined;
  const previewing = (opts: OpenOpts) => ({ preview: opts?.preview ?? true });
  const openDiff = (path: string, opts?: OpenOpts) => {
    if (targetSession) {
      const diffRoot = opts?.root ?? targetRoot;
      const diffRooted = diffRoot === undefined ? {} : { root: diffRoot };
      openEditorTab(
        {
          kind: 'diff',
          session: targetSession.id,
          path,
          ...diffRooted,
          ...(opts?.gitArea === undefined ? {} : { git_area: opts.gitArea }),
        },
        undefined,
        previewing(opts),
      );
    }
  };
  const openCommitFile = (path: string, sha: string, opts?: OpenOpts) => {
    if (targetSession) {
      const commitRoot = opts?.root ?? targetRoot;
      const commitRooted = commitRoot === undefined ? {} : { root: commitRoot };
      openEditorTab(
        { kind: 'commit', session: targetSession.id, path, sha, ...commitRooted },
        undefined,
        previewing(opts),
      );
    }
  };
  const openSearchFile = (path: string, line?: number, opts?: OpenOpts) => {
    if (!targetSession) return;
    const position = line !== undefined ? { line, column: 1 } : undefined;
    // A directory target's files are `external` tabs — the kind that carries a
    // root through the editor, its buffer, its drafts, and its save.
    if (targetRoot !== undefined) {
      openEditorTab(
        { kind: 'external', session: targetSession.id, path, root: targetRoot },
        position,
        previewing(opts),
      );
      return;
    }
    openFile(targetSession.id, path, position, previewing(opts));
  };

  const mergeLayout = useCallback(
    (next: Layout) => uiState.update({ layout: { ...uiState.current().layout, ...next } }),
    [uiState],
  );
  const canvasLayout = canvasTool
    ? layoutForPanels(
        uiState.snapshot.layout,
        isHorizontalDock(sidebarPosition)
          ? ['canvas-editor-height', 'canvas-tool-height']
          : ['canvas-editor-width', 'canvas-tool-width'],
      )
    : undefined;

  // An empty pane of a chat project lists its chats (chat-mode C32). The
  // instructions open as the folder's CLAUDE.md through the project-directory
  // target, which needs no chat to exist yet.
  const chatHome: ChatProjectHomeTarget | null =
    project && isChatProject(project)
      ? {
          project,
          sessions,
          // The detail lists every session of the project (M17b): the fallback list may not yet.
          sessionsKnown: projectDetail !== undefined,
          accounts,
          onNewChat: () => openCreate('agent'),
          onOpenInstructions: projectDirectory
            ? () =>
                openEditorTab(
                  {
                    kind: 'external',
                    session: UNTITLED_SESSION,
                    path: 'CLAUDE.md',
                    root: projectDirectory.path,
                  },
                  undefined,
                  { preview: false },
                )
            : undefined,
          onArchived: closeTab,
        }
      : null;
  // A Claude chat created in a chat project opens in chat view (C32).
  const onSessionCreated = (session: Session) => {
    const target =
      profileProjects.data?.find((p) => p.id === session.project_id) ??
      (session.project_id === project?.id ? project : undefined);
    const view = createdSessionView(session, target, terminalViews.defaultView);
    if (view) expectCreated(session.id, view.stored);
    void navigate(`/project/${session.project_id}/session/${session.id}`);
  };

  const phoneWarm = phoneWarmSessions({ narrow: isNarrow, session: phoneSession, view: phoneView });

  if (!validProject) return null;
  if (windowIdentity && !project && detail.error && uiState.loaded && profileId)
    return (
      <FileCloseScope state={baseUiState}>
        <ProjectRecovery
          profileId={profileId}
          snapshot={baseUiState.snapshot}
          retry={() => void detail.refetch()}
          onClose={(paneId, ref, signal) =>
            ref.type === 'editor' && ref.tab.kind === 'untitled'
              ? drafts.requestDiscard(paneId, ref, signal)
              : closeRecoveredFile(baseUiState, paneId, ref)
          }
        />
        {drafts.dialogs}
      </FileCloseScope>
    );
  // The gate needs the project ROW, not its detail: within a profile the row is
  // already in hand when the URL changes, so switching projects renders straight
  // into the new one (its session list arriving a beat later) instead of
  // replacing the workspace with a spinner.
  if (!uiState.loaded || !project || !chunksReady) {
    return <div className="flex h-full items-center justify-center text-sm text-fg-muted">…</div>;
  }

  // The sidebars render identically in both layouts; only the collapse/close
  // action differs (panel-collapse on desktop, overlay-dismiss on a phone).
  const navigatorPanel = (onCollapse: () => void) => (
    <NavigatorSidebar
      externalControls={!isNarrow}
      mode={sidebarMode}
      artifacts={
        artifactsOffered
          ? {
              target: artifactsTarget,
              actions: artifactActions
                ? {
                    projectId,
                    accounts,
                    accountsPending: accountsQuery.isPending,
                    sessions,
                    onStarted: onSessionCreated,
                  }
                : null,
            }
          : null
      }
      onModeChange={(m) => {
        const patch = navigatorPatch(m);
        if (patch.sidebar_mode !== undefined) uiState.update(patch);
      }}
      onCollapse={onCollapse}
      projectId={projectId}
      repoId={project.repo_id}
      sessions={sessions}
      target={sidebarTarget}
      browseRequest={browseRequest}
      onFiletreeRootChange={rememberFiletreeRoot}
      compilableExtensions={compilation.extensions}
      onOpenCompilationSettings={compilation.openSettings}
      onOpenFile={openTreeFile}
      onOpenExternalFile={openExternalFile}
      onOpenTerminalIn={openTerminalIn}
      activeFilePath={activeFilePath}
      activeExternalTab={activeExternalTab}
      activeDiffPath={activeDiffPath}
      onOpenDiff={openDiff}
      onOpenCommitFile={openCommitFile}
      onOpenSearchFile={openSearchFile}
    />
  );
  const openHuddle = (id: string) => {
    const target = profileProjects.data?.find((item) => item.id === id);
    if (target && huddleSupported) setHuddleTarget({ project: id, repo: target.repo_id });
  };
  const projectActions = {
    onNewHuddleIn: huddleSupported ? openHuddle : undefined,
    onNewSessionIn: (pid: string) => openCreateIn('agent', pid),
    onNewTerminalIn: (pid: string) => openCreateIn('terminal', pid),
    onMoveProject: moveProject,
  };
  const sessionActions = (
    <SessionCreateActions
      tooltipSide={isNarrow ? 'left' : dockTooltipSide(sidebarPosition)}
      wallpaperInk={isNarrow || clientSettingsNow.sidebarAlignment === 'stretch'}
      onNewSession={() => openCreate('agent')}
      onNewTerminal={() => openCreate('terminal')}
      onNewHuddle={huddleSupported ? () => openHuddle(projectId) : undefined}
    />
  );
  const sessionsPanel = (
    <SessionSidebar
      showProjectNames={showAllSessions}
      activityGroups={clientSettingsNow.sessionActivityGroups}
      attentionExpanded={attentionExpanded}
      onAttentionExpandedChange={setAttentionExpanded}
      collapsedProjects={collapsedSessionProjects}
      onToggleProject={(key) =>
        setCollapsedSessionProjects((current) => {
          const next = new Set(current);
          if (next.has(key)) next.delete(key);
          else next.add(key);
          return next;
        })
      }
      searchFocusRequest={sessionSearchFocusRequest}
      query={sessionQuery}
      setQuery={setSessionQuery}
      showArchived={showArchivedSessions}
      onShowArchivedChange={setShowArchivedSessions}
      groups={sessionGroups}
      accounts={accounts}
      activeSessionId={activeSessionId}
      onReorder={persistReorder}
      onPromote={(id) => {
        const session = tabSessions.find((s) => s.id === id);
        if (session) layout.ensureSession(session);
      }}
      archived={archivedSessions}
      onArchived={closeTab}
      onArchiveDrop={sidebarSessionSelection.onArchive}
      selection={sidebarSessionSelection}
      projectActions={projectActions}
    />
  );

  const statusAccounts = new Map(accounts.map(({ id, label }) => [id, label]));
  const sessionsPanelOpen = isNarrow ? narrowSessions : canvasTool === 'sessions';
  const statusSections =
    clientSettingsNow.sessionStatusBar && !paneWindow
      ? sessionActivitySections(
          filterSessionGroups(
            sessionGroups,
            sessionSearchTerms(sessionsPanelOpen ? sessionQuery : ''),
            renderTitle,
            statusAccounts,
          ),
          clientSettingsNow.sessionActivityGroups,
        )
      : null;
  const statusEntries: StatusEntry[] = [
    ...(attentionExpanded ? (statusSections?.waiting ?? []) : []).map((session) => ({ session })),
    ...(statusSections?.displayedGroups.flatMap((group): StatusEntry[] => {
      if (
        !group.sessions.length ||
        (showAllSessions && collapsedSessionProjects.has(group.projectId))
      )
        return [];
      return [
        ...(showAllSessions ? [{ project: group }] : []),
        ...group.sessions.map((session) => ({ session })),
      ];
    }) ?? []),
  ];
  const statusBar: SessionStatusBarProps | undefined = statusEntries.length
    ? {
        entries: statusEntries,
        position: clientSettingsNow.sessionStatusBarPosition,
        accountLabel: statusAccounts,
        activeSessionId,
        onPromote: (id) => {
          const session = tabSessions.find((entry) => entry.id === id);
          if (session) layout.ensureSession(session);
        },
        onArchived: closeTab,
        selection: sidebarSessionSelection,
        projectActions,
      }
    : undefined;
  const joinedStatus = statusBar && !isNarrow && statusBar.position === sidebarPosition;
  const separateStatus = joinedStatus ? undefined : statusBar;
  const statusFirst = separateStatus?.position === 'top' || separateStatus?.position === 'left';
  const statusEdge = separateStatus && (
    <div className="workspace-status-edge">
      <SessionStatusBar {...separateStatus} />
    </div>
  );

  // Free-form tiling area (SPEC §8): editor and terminal tabs live in a
  // recursive split tree (`layout_tree`); every open terminal is kept mounted
  // by `KeepAliveHost` and its DOM adopted into whichever pane shows it, so
  // PTYs never drop. A session's resume button and ports overlay the
  // bottom-right of ITS OWN pane (PaneSessionOverlay). The DnD context wraps
  // the WHOLE workspace (not just this area) so a strip drag can land on the
  // sidebar's archive targets.
  const mainArea = isNarrow ? (
    <LocalPhonePane
      sessions={sessions}
      selected={phoneSession}
      select={selectPhoneSession}
      terminalViews={terminalViews}
      view={phoneView}
      onSetView={setPhoneView}
    />
  ) : (
    <div className="flex h-full flex-col">
      {compilation.watchers}
      <ContentMotion
        className="min-h-0 flex-1"
        motionKey={JSON.stringify([
          scopeKey,
          uiState.snapshot.layout_ref,
          allLeaves(layout.tree).map((leaf) => leaf.id),
        ])}
      >
        <TileTree
          tree={layout.tree}
          filetreeRoot={filetreeRoot ?? targetRoot ?? targetSession?.worktree_path ?? null}
          sessions={tabSessions}
          reveal={reveal}
          onActivateTab={onActivateTab}
          onCloseTab={onCloseTab}
          onPromoteTab={promoteTab}
          onArchived={closeTab}
          onFocusLeaf={focusLeaf}
          onScrollDrive={claimScrollDriver}
          onResize={layout.resize}
          onDropTab={onDropTab}
          onSetTabView={layout.setView}
          compilableExtensions={compilation.extensions}
          compilationProviders={compilation.providers}
          compilationRunningKeys={compilation.runningKeys}
          onRunCompilation={(leafId, tab, copy) => void compilation.run(leafId, tab, copy)}
          onSetCompilationMode={compilation.setMode}
          onOpenCompilationSettings={compilation.openSettings}
          onRevealPreviewSource={revealPreviewSource}
          onRevealCompiledSource={revealCompiledSource}
          onNewUntitled={() => void drafts.create()}
          onRevealFile={revealFileTab}
          onRenameFile={renameFileTab}
          terminalViews={terminalViews}
          onSetTerminalView={(leafId, ref, view) =>
            layout.setTerminalView(leafId, ref, view, terminalViews.defaultView)
          }
          focusedLeafId={layout.focusedLeaf.id}
          scrollDriverLeafId={scrollDriverLeafId}
          scrollChannel={`${profileId ?? ''}:${scopeKey}`}
        />
      </ContentMotion>
    </div>
  );

  // KeepAliveHost wraps BOTH layouts: crossing the breakpoint (a tablet
  // rotation, a resized window) swaps the shell without remounting it, so
  // open terminals keep their scrollback and PTY attachments. Under
  // project-based layout it also holds the OTHER projects' terminals (parked,
  // detached) so switching project parks them instead of rebuilding them.
  const workspace = (
    <KeepAliveHost
      tree={layout.tree}
      parked={[...parkedSessions, ...phoneVisited, ...(phoneSession ? [phoneSession] : [])].filter(
        (id) => tabSessions.some((session) => session.id === id && session.kind !== 'huddle'),
      )}
      onOpenFile={openFromTerminal}
      onOpenPastChatLink={openPastChatLink}
      viewOf={terminalViews.viewOf}
      alsoWarm={phoneWarm}
    >
      <TilingDnd
        onDrop={layout.drop}
        onDropPane={layout.dropPane}
        onArchive={(id) => sidebarSessionSelection.onArchive([id])}
        renderOverlay={(ref) => {
          const s =
            ref.type !== 'editor' ? tabSessions.find((x) => x.id === ref.session) : undefined;
          const label =
            ref.type !== 'editor'
              ? s
                ? renderTitle(s)
                : ref.session.slice(0, 8)
              : (ref.tab.path.split('/').pop() ?? ref.tab.path);
          return (
            <div className="rounded-md bg-elevated px-2.5 py-1 text-xs text-fg shadow-lg">
              {label}
            </div>
          );
        }}
      >
        <div className="workspace-layout relative flex h-full min-h-0 gap-[var(--ui-surface-gap)] overflow-hidden p-[var(--ui-surface-gap)]">
          <div className="workspace-status-layout" data-status-position={separateStatus?.position}>
            {statusFirst && statusEdge}
            <div className="workspace-status-content relative gap-[var(--ui-surface-gap)]">
              {paneWindow ? (
                <div className="min-w-0 flex-1">{mainArea}</div>
              ) : isNarrow ? (
                /* Narrow (SPEC §12): both rails stay put; expanding opens the sidebar
             as an overlay above the tiling area — a translucent ground dims
             what stays behind (HUMANS.md transparency, no borders). */
                <>
                  <CollapsedSidebarRail
                    mode={sidebarMode}
                    artifactsOffered={artifactsOffered}
                    onExpand={() => animateSidebar(() => setNarrowNav(true))}
                    onSelect={(m) => {
                      const patch = navigatorPatch(m);
                      if (patch.sidebar_mode !== undefined) uiState.update(patch);
                      animateSidebar(() => setNarrowNav(true));
                    }}
                  />
                  <div className="min-w-0 flex-1">{mainArea}</div>
                  <CollapsedSessionsRail
                    groups={sessionGroups}
                    accounts={accounts}
                    activeSessionId={activeSessionId}
                    onReorder={persistReorder}
                    onPromote={(id) => {
                      const session = tabSessions.find((s) => s.id === id);
                      if (session) layout.ensureSession(session);
                    }}
                    expanded={narrowSessions}
                    showProjectNames={showAllSessions}
                    showDots={!clientSettingsNow.sessionStatusBar}
                    onToggle={() => animateSidebar(() => setNarrowSessions((open) => !open))}
                    onShowArchived={() =>
                      animateSidebar(() => {
                        setShowArchivedSessions(true);
                        setNarrowSessions(true);
                      })
                    }
                    onSearch={() => {
                      requestSessionSearchFocus((request) => request + 1);
                      animateSidebar(() => setNarrowSessions(true));
                    }}
                    sessionActions={sessionActions}
                    onArchived={closeTab}
                    onArchiveDrop={sidebarSessionSelection.onArchive}
                    selection={sidebarSessionSelection}
                    projectActions={projectActions}
                  />
                  {narrowNav && (
                    <>
                      <button
                        type="button"
                        aria-label="Close the navigator"
                        className="absolute inset-0 z-30 bg-ground/60"
                        onClick={() => animateSidebar(() => setNarrowNav(false))}
                      />
                      <div
                        style={{ viewTransitionName: 'workspace-navigator' }}
                        className="absolute inset-y-1.5 left-11 z-40 w-[min(20rem,calc(100%-4.5rem))] shadow-xl"
                      >
                        {navigatorPanel(() => animateSidebar(() => setNarrowNav(false)))}
                      </div>
                    </>
                  )}
                  {narrowSessions && (
                    <>
                      <button
                        type="button"
                        aria-label="Close the session list"
                        className="absolute inset-y-0 left-0 right-11 z-30 bg-ground/60"
                        onClick={() => animateSidebar(() => setNarrowSessions(false))}
                      />
                      <div
                        style={{ viewTransitionName: 'workspace-sessions' }}
                        className="absolute inset-y-1.5 right-11 z-40 w-[min(20rem,calc(100%-4.5rem))] shadow-xl"
                      >
                        {sessionsPanel}
                      </div>
                    </>
                  )}
                </>
              ) : (
                <ToolCanvas
                  tool={canvasTool}
                  artifactsOffered={artifactsOffered}
                  position={sidebarPosition}
                  alignment={clientSettingsNow.sidebarAlignment}
                  status={joinedStatus ? statusBar : undefined}
                  onMove={(position) => updateClientSettings({ sidebarPosition: position })}
                  onSelect={selectTool}
                  sessionActions={sessionActions}
                  onSearchSessions={() => requestSessionSearchFocus((request) => request + 1)}
                  defaultLayout={canvasLayout}
                  onResize={mergeLayout}
                  editor={mainArea}
                >
                  {canvasTool === 'sessions'
                    ? sessionsPanel
                    : canvasTool && navigatorPanel(() => selectTool(null))}
                </ToolCanvas>
              )}
            </div>
            {!statusFirst && statusEdge}
          </div>
          {huddleTarget && profileId && (
            <NewHuddleDialog
              profile={profileId}
              project={huddleTarget.project}
              repo={huddleTarget.repo}
              onClose={() => setHuddleTarget(null)}
              onOpened={(session) => {
                void navigate(`/project/${session.project_id}/session/${session.id}`);
              }}
            />
          )}
          <CreateSessionHost
            opener={createOpener}
            projectId={projectId}
            repoId={project.repo_id}
            onCreated={onSessionCreated}
          />
          {drafts.dialogs}
          {compilation.settingsDialog}
        </div>
      </TilingDnd>
    </KeepAliveHost>
  );
  return (
    <FileCloseScope state={baseUiState}>
      <NativeWindowRecovery profileId={profileId} snapshot={baseUiState.snapshot}>
        <ChatProjectHomeContext.Provider value={chatHome}>
          {workspace}
        </ChatProjectHomeContext.Provider>
      </NativeWindowRecovery>
    </FileCloseScope>
  );
}
