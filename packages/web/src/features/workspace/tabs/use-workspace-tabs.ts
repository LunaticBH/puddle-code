import { huddleShellSupported } from '../../huddle/documents/queries';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import type { Session, TabRef, TerminalTabView } from '@puddle/shared';
import { toast } from 'sonner';
import { huddleSourcePaths } from '@puddle/shared';
import { tabKind } from '../../editor/tabs/editor-tabs';
import { wsManager } from '../../../lib/transport/ws';
import { rememberClosedTab, takeClosedTab } from './closed-tabs';
import { pendingOpenOptions, takePendingOpen, type PendingOpen } from './pending-open';
import {
  allLeaves,
  findLeaf,
  storedTerminalView,
  tabRefKey,
  terminalViewOf,
  type DropEdge,
} from '../layout/layout-tree';
import type { LayoutController } from '../layout/useLayoutTree';
import type { UiStateHandle } from '../use-ui-state';
import { desktopWindowContext } from '../../windows/window-context';
import {
  hasInactiveSavedSession,
  consumeNativeSessionActivation,
} from '../../windows/navigation/session-restoration';
import type { ChatAvailability } from '../../chat/availability';
import { CHAT_REVEAL_LINES } from '../../chat/reveal/messages';
import { clearPendingChatReveal, requestChatReveal } from '../../chat/reveal/pending';
import { chatRevealAction, clearChatRevealState, readChatReveal } from '../../chat/reveal/state';
import { setPhoneViewChoice } from '../../mobile/use-phone-view';
import { phoneTabView, storedPhoneView } from '../../mobile/phone-chat';

/** What a chat reveal needs to know about the host before it opens a session (M10a). */
export interface WorkspaceRevealInputs {
  /** The daemon version query has data. */
  versionKnown: boolean;
  /** The daemon version query failed with no data. */
  versionFailed: boolean;
  availability: (session: string) => ChatAvailability;
  defaultView: TerminalTabView;
}

/** Own URL restoration, terminal navigation and closed-tab history for a workspace. */
export function useWorkspaceTabs({
  layout,
  uiState,
  scopeKey,
  projectScoped,
  sessions,
  allSessions,
  projectReady,
  isNarrow,
  onNavigate,
  claimScrollDriver,
  requestDiscard,
  reveal,
}: {
  layout: LayoutController;
  uiState: UiStateHandle;
  scopeKey: string;
  projectScoped: boolean;
  sessions: Session[];
  allSessions: Session[] | undefined;
  projectReady: boolean;
  isNarrow: boolean;
  onNavigate: () => void;
  claimScrollDriver: (id: string) => void;
  requestDiscard: (leafId: string, ref: TabRef, signal?: AbortSignal) => Promise<boolean>;
  reveal: WorkspaceRevealInputs;
}) {
  const params = useParams();
  const projectId = params['id'] ?? '';
  const activeSessionId = params['sid'] ?? null;
  const navigate = useNavigate();
  const location = useLocation();
  const notificationKey =
    (location.state as { notificationSession?: unknown } | null)?.notificationSession ===
    activeSessionId
      ? location.key
      : null;
  // A chat reveal for the active session (M10a), one-shot router state like
  // the notification's. It does not depend on the version: the run waits for it.
  const revealKey =
    readChatReveal(location.state)?.session === activeSessionId && activeSessionId !== null
      ? location.key
      : null;
  const revealReady = revealKey !== null && (reveal.versionKnown || reveal.versionFailed);
  const revealRef = useRef(reveal);
  revealRef.current = reveal;
  const locationRef = useRef(location);
  locationRef.current = location;
  // Location keys whose reveal a run took: never twice, even on a remount.
  const consumedReveals = useRef(new Set<string>());
  const route = useRef({ projectId, activeSessionId });
  route.current = { projectId, activeSessionId };
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const uiStateRef = useRef(uiState);
  uiStateRef.current = uiState;
  const allSessionsRef = useRef(allSessions);
  allSessionsRef.current = allSessions;
  const tabSessions = allSessions ?? sessions;
  const activeSessionKind = tabSessions.find((session) => session.id === activeSessionId)?.kind;
  const isNarrowRef = useRef(isNarrow);
  isNarrowRef.current = isNarrow;
  const onNavigateRef = useRef(onNavigate);
  onNavigateRef.current = onNavigate;
  const [phoneSelection, setPhoneSelection] = useState<string | null>(null);
  const [phoneVisited, setPhoneVisited] = useState<string[]>([]);
  const selectPhoneSession = useCallback((id: string) => {
    setPhoneSelection(id);
    setPhoneVisited((ids) => (ids.includes(id) ? ids : [...ids, id]));
  }, []);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Restore-on-open runs once per project VISIT, not per mount: switching
  // projects in the sidebar re-runs it against the new project's stored
  // active session (which per-project layouts make a distinct value).
  const [restoredProject, setRestoredProject] = useState<string | null>(null);
  const restored = restoredProject === projectId;
  const firstSessionBinding = useRef(true);
  // Set when the active tab is closed: the router clears the URL param a
  // render later, so this stops the deep-link effect resurrecting the tab in
  // the interim (it would otherwise leave a zombie header — no active session).
  const justClosedActive = useRef<string | null>(null);
  // A session opened from ANOTHER project's group in the sidebar (SPEC §11):
  // under project-based layouts that project keeps its own tree, so the tab
  // cannot be opened here — the gesture navigates instead, and the navigation
  // effect opens it once THAT project's layout is the live one. `pin` carries
  // whether the gesture meant permanent (a drop, a double-click) or preview (a
  // single click). This survives the switch because the query keeps the previous
  // detail, so the workspace re-renders rather than remounting.
  // A native switch also carries the source tab's view (see `PendingOpen`).
  const pendingOpen = useRef<PendingOpen | null>(null);
  // Follow an exact native switch only in the viewer that was focused on the
  // source session. Native new/clear/fork preserve both terminal tabs; explicit
  // resume keeps the existing preview-navigation behaviour.
  useEffect(
    () =>
      wsManager.onSessionSwitched((event) => {
        if (event.source_session !== activeSessionId) return;
        const creation = event.cause !== 'resume';
        // The conversation continues in the target, so its tab keeps the view
        // the owner was reading it in (chat or terminal). The focused pane
        // decides when the session is open in more than one.
        const { tree, focusedLeaf } = layoutRef.current;
        const view = terminalViewOf(tree, event.source_session, focusedLeaf.id);
        pendingOpen.current = {
          session: event.target_session,
          pin: creation,
          view: { stored: view },
        };
        if (event.target_project === projectId) {
          layoutRef.current.ensureSession(
            { id: event.target_session, kind: 'agent' },
            {
              preview: !creation,
              ...(creation ? { keepSession: event.source_session } : {}),
              view,
            },
          );
        }
        void navigate(`/project/${event.target_project}/session/${event.target_session}`);
      }),
    [activeSessionId, navigate, projectId],
  );

  // Restore-on-open: land on the stored active session unless the URL already
  // deep-links one. Navigation only follows a stored session of THIS project
  // (the project detail's own list decides — entering project A must not yank
  // the URL to wherever the profile last worked), so restore never waits on
  // anything beyond the detail fetch and terminals open immediately.
  // It waits for THIS project's detail (`projectDetail`), never the stale row a
  // switch renders through: the stored session is looked up in that list.
  useEffect(() => {
    if (restored || !uiState.loaded || !projectReady) return;
    setRestoredProject(projectId);
    const stored = uiState.snapshot.active_session;
    const storedSession = sessions.find((s) => s.id === stored);
    if (
      !activeSessionId &&
      storedSession &&
      storedSession.status !== 'archived' &&
      !(desktopWindowContext() && hasInactiveSavedSession(uiState.snapshot, storedSession.id))
    ) {
      void navigate(`/project/${projectId}/session/${storedSession.id}`, { replace: true });
    }
  }, [restored, uiState, projectReady, sessions, activeSessionId, navigate, projectId]);

  // A session navigation or explicit notification click ensures a terminal for
  // that session and focuses it — added to the currently focused pane if absent,
  // else just focused — and records it as the stored active session (for reload
  // restore + the left-sidebar bind). This must fire ONCE per navigation, not on
  // every render: re-running it would re-assert the session's terminal as its
  // leaf's active tab, so clicking a file tab that shares the pane would flip
  // straight back to the terminal. Hence the ref-based `uiState`/`layout` access
  // and the deps limited to what actually changes on navigation.
  //
  // A chat reveal is decided first: it waits, before anything is used up,
  // until the session is listed and the version read has settled, so the tab
  // opens once, in the view the reveal needs.
  useEffect(() => {
    if (!restored) return;
    const here = locationRef.current;
    const target = readChatReveal(here.state);
    const hostState: unknown = window.history.state;
    const inputs = revealRef.current;
    const revealing = chatRevealAction({
      reveal: target,
      key: here.key,
      live: readChatReveal(
        typeof hostState === 'object' && hostState !== null
          ? (hostState as { usr?: unknown }).usr
          : null,
      ),
      consumed: consumedReveals.current,
      activeSession: activeSessionId,
      listed: tabSessions.some((session) => session.id === activeSessionId),
      versionKnown: inputs.versionKnown,
      versionFailed: inputs.versionFailed,
      availability: activeSessionId === null ? 'unavailable' : inputs.availability(activeSessionId),
      narrow: isNarrowRef.current,
    });
    if (revealing === 'wait') return;
    // Taken in this run, which opens the session, and cleared from the entry.
    const finishReveal = () => {
      if (revealing === 'none' || target === null) return;
      consumedReveals.current.add(here.key);
      if (revealing === 'reveal') requestChatReveal(target.session, target.cursor, here.key);
      else toast(revealing === 'terminal' ? CHAT_REVEAL_LINES.terminal : CHAT_REVEAL_LINES.failed);
      clearChatRevealState();
    };
    const initial = firstSessionBinding.current;
    firstSessionBinding.current = false;
    if (isNarrowRef.current) {
      if (activeSessionId) {
        setPhoneSelection(activeSessionId);
        setPhoneVisited((ids) => (ids.includes(activeSessionId) ? ids : [...ids, activeSessionId]));
        // Stored by the phone's own rule, so a later change of the default still applies.
        if (revealing === 'reveal') {
          const { tree, focusedLeaf } = layoutRef.current;
          setPhoneViewChoice(
            activeSessionId,
            storedPhoneView({
              view: 'chat',
              tabView: phoneTabView(tree, activeSessionId, focusedLeaf.id),
              defaultView: inputs.defaultView,
            }),
          );
        }
      }
      finishReveal();
      onNavigateRef.current();
      return;
    }
    // Navigation is how a phone picks a session — the overlay's job is done.
    onNavigateRef.current();
    if (!activeSessionId) {
      justClosedActive.current = null; // close completed; the URL caught up
      return;
    }
    // A notification click and a chat reveal both open the session they name.
    const named = notificationKey !== null || revealing !== 'none';
    if (
      initial &&
      !named &&
      desktopWindowContext() &&
      hasInactiveSavedSession(uiStateRef.current.current(), activeSessionId)
    )
      return;
    // Don't re-open the tab we're closing while the URL param still lags.
    if (activeSessionId === justClosedActive.current && !named) return;
    justClosedActive.current = null;
    // A gesture that had to cross projects to reach its layout (see
    // `pendingOpen`) says how the tab lands; any other navigation is a plain
    // single click. An intent for this session waits until the session is in the
    // list (a new chat navigates before the refetch lands); any other navigation
    // drops it, so a stale one cannot pin a later open.
    // Single-click navigation opens the session as an ephemeral preview tab
    // (VSCode-style); double-clicking its tab promotes it to permanent.
    const selected = tabSessions.find((session) => session.id === activeSessionId);
    const { use: intent, keep } = takePendingOpen(
      pendingOpen.current,
      activeSessionId,
      selected !== undefined,
    );
    pendingOpen.current = keep;
    if (!selected || (selected.kind === 'huddle' && !huddleShellSupported())) return;
    // A native switch into another project's layout lands here with its view.
    // A reveal stores the chat view as the tab toggle does, in the same call.
    const options = pendingOpenOptions(intent, activeSessionId);
    layoutRef.current.ensureSession(
      selected,
      revealing === 'reveal'
        ? { ...options, view: storedTerminalView('chat', inputs.defaultView) }
        : options,
    );
    finishReveal();
    const ui = uiStateRef.current;
    if (ui.snapshot.active_session !== activeSessionId) {
      ui.update({ active_session: activeSessionId });
    }
    if (notificationKey && desktopWindowContext())
      consumeNativeSessionActivation(activeSessionId, notificationKey);
    // `revealReady`, never the version alone: without a reveal the run must
    // not repeat when the version arrives (see above).
  }, [
    restored,
    activeSessionId,
    activeSessionKind,
    notificationKey,
    projectReady,
    revealKey,
    revealReady,
  ]);

  // A pending reveal belongs to its history entry: another drops it.
  useEffect(() => clearPendingChatReveal(location.key), [location.key]);
  useEffect(() => () => clearPendingChatReveal(), []);

  // Closing a session from the sidebar / its lifecycle menu removes its terminal
  // from the tree; if it was the URL-bound one, drop the binding.
  const closeTab = useCallback(
    (id: string) => {
      const wasActive = activeSessionId === id;
      const stillBound =
        mounted.current &&
        route.current.projectId === projectId &&
        route.current.activeSessionId === id;
      if (wasActive && stillBound) justClosedActive.current = id;
      const session = tabSessions.find((item) => item.id === id);
      // Archive stops/hides the session, but retains its editable source just
      // like ordinary file tabs associated with an archived agent.
      layout.removeSession(
        id,
        session?.huddle_id
          ? huddleSourcePaths(session.huddle_id).map((path) => ({ session: id, path }))
          : undefined,
      );
      if (wasActive) {
        if (uiState.current().active_session === id) uiState.update({ active_session: null });
        if (stillBound) void navigate(`/project/${projectId}`);
      }
    },
    [layout, uiState, activeSessionId, navigate, projectId, tabSessions],
  );
  // Activating a tab focuses its pane; activating a terminal also navigates so
  // the left sidebar binds to it. A terminal tab may belong to ANOTHER project
  // (the cross-project sidebar can open one here), so navigate to the session's
  // OWN project — otherwise the URL keeps this project and the file tree, bound
  // to a session it doesn't own, shows empty. Closing a pane tab mirrors `closeTab`.
  const onActivateTab = useCallback(
    (leafId: string, ref: TabRef) => {
      claimScrollDriver(leafId);
      layout.activate(leafId, ref);
      if (ref.type !== 'editor' && ref.session !== activeSessionId) {
        // Navigate only when the owner is KNOWN: guessing the current project
        // while the all-sessions list is still loading would bind another
        // project's session under the wrong URL (empty header + file tree).
        // The tab itself activates regardless; the URL catches up on the next
        // click once the list has landed. Already-bound sessions skip the
        // navigate — pane-body clicks would otherwise pile up history entries.
        const owner = tabSessions.find((s) => s.id === ref.session)?.project_id;
        if (owner) void navigate(`/project/${owner}/session/${ref.session}`);
      }
    },
    [layout, navigate, tabSessions, activeSessionId, claimScrollDriver],
  );
  const onCloseTab = useCallback(
    (leafId: string, ref: TabRef, signal?: AbortSignal) => {
      // Closing an untitled tab discards its profile-store draft — confirm
      // first (the dialogue below); nothing else lists orphaned drafts.
      if (ref.type === 'editor' && tabKind(ref.tab) === 'untitled') {
        return requestDiscard(leafId, ref, signal);
      }
      // Remember where it sat so `tab.reopen` can put it back in the same pane
      // at the same position (SPEC §11). Untitled drafts return above: closing
      // one DELETES it, so there is nothing to reopen.
      const from = findLeaf(layout.tree, leafId);
      const index = from?.tabs.findIndex((t) => tabRefKey(t) === tabRefKey(ref)) ?? -1;
      rememberClosedTab(scopeKey, { leafId, index: Math.max(0, index), ref });
      layout.close(leafId, ref);
      const otherView =
        ref.type === 'huddle' &&
        allLeaves(layout.tree).some(
          (leaf) =>
            leaf.id !== leafId &&
            leaf.tabs.some((tab) => tab.type === 'huddle' && tab.session === ref.session),
        );
      if (ref.type !== 'editor' && ref.session === activeSessionId && !otherView) {
        justClosedActive.current = ref.session;
        uiState.update({ active_session: null });
        void navigate(`/project/${projectId}`);
      }
    },
    [layout, activeSessionId, uiState, navigate, projectId, scopeKey, requestDiscard],
  );
  // `tab.reopen`: put the last closed tab back where it was — same pane, same
  // position in its strip — through the very path a drag takes (`center` drop),
  // so it lands permanent and focused. A closure whose session has since gone is
  // discarded rather than resurrected; while the full session list is still
  // loading nothing is known to be dead, so everything stays reopenable.
  const reopenClosedTab = useCallback(() => {
    const live = allSessionsRef.current;
    const alive = live
      ? new Set(live.filter((s) => s.status !== 'archived').map((s) => s.id))
      : null;
    const entry = takeClosedTab(scopeKey, (ref) => {
      if (alive === null) return true;
      const sid = ref.type !== 'editor' ? ref.session : ref.tab.session;
      return alive.has(sid);
    });
    if (!entry) return;
    const { ref } = entry;
    // The pane it came from may itself be gone (a leaf that loses its last tab
    // collapses): then the tab joins the pane being worked in, appended rather
    // than forced to a position in a strip it never belonged to.
    const home = findLeaf(layout.tree, entry.leafId);
    const leafId = home ? entry.leafId : layout.focusedLeaf.id;
    const index = home ? entry.index : undefined;
    layout.drop({ ref, fromLeafId: leafId, toLeafId: leafId, edge: 'center', index });
    // A reopened terminal claims the URL, exactly as activating its tab does.
    if (ref.type !== 'editor' && ref.session !== activeSessionId) {
      const owner = tabSessions.find((s) => s.id === ref.session)?.project_id;
      if (owner) void navigate(`/project/${owner}/session/${ref.session}`);
    }
  }, [layout, scopeKey, activeSessionId, tabSessions, navigate]);
  // A sidebar drag (file row / session row or dot) dropped onto a pane: open a
  // PERMANENT tab there through the same dropTab path strip drags use — centre
  // inserts, an edge splits — so a drag opens and positions in one gesture.
  // As an OPEN (`copy`), not a move: a file already open elsewhere gains a
  // second tab sharing its buffer rather than being yanked from its pane
  // (dropTab keeps terminals unique — those still move). A dropped session
  // also claims the URL, like activating its tab would.
  const onDropTab = useCallback(
    (
      leafId: string,
      ref: TabRef,
      edge: DropEdge,
      move?: { fromLeafId?: string; index?: number },
    ) => {
      if (move?.fromLeafId) {
        layout.drop({
          ref,
          fromLeafId: move.fromLeafId,
          toLeafId: leafId,
          edge,
          index: move.index,
        });
        return;
      }
      const owner =
        ref.type !== 'editor'
          ? tabSessions.find((s) => s.id === ref.session)?.project_id
          : undefined;
      // Under project-based layouts, a session from another project belongs in
      // THAT project's tree — dropping it here would file it under this project
      // and then navigate away from the pane it landed in, so the tab vanished
      // with the layout it was filed in. Switch projects and open it there
      // instead, permanent as a drop implies. The dropped POSITION cannot
      // follow: it names a pane in a tree that is not the destination's.
      if (projectScoped && owner !== undefined && owner !== projectId && ref.type !== 'editor') {
        pendingOpen.current = { session: ref.session, pin: true };
        void navigate(`/project/${owner}/session/${ref.session}`);
        return;
      }
      layout.drop({
        ref,
        fromLeafId: leafId,
        toLeafId: leafId,
        edge,
        copy: true,
        index: move?.index,
      });
      if (ref.type !== 'editor' && ref.session !== activeSessionId && owner !== undefined) {
        void navigate(`/project/${owner}/session/${ref.session}`);
      }
    },
    [layout, activeSessionId, tabSessions, navigate, projectScoped, projectId],
  );

  /**
   * A session this window just created lands in `view` when navigation opens
   * it (a chat in a chat project, chat-mode C32). Still a preview tab, as any
   * single-click navigation is.
   */
  const expectCreated = useCallback((session: string, view: TerminalTabView | undefined) => {
    pendingOpen.current = { session, pin: false, view: { stored: view } };
  }, []);

  return {
    expectCreated,
    closeTab,
    onActivateTab,
    onCloseTab,
    onDropTab,
    reopenClosedTab,
    phoneSelection,
    phoneVisited,
    selectPhoneSession,
  };
}
