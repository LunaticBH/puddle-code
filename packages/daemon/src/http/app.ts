import { randomUUID } from 'node:crypto';
import { isStorageFull } from '../storage/errors.js';
import { storageUnavailable, type StorageMonitor } from '../storage/monitor.js';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { compressJson } from './compression.js';
import { revalidateJson } from './revalidation.js';
import type { UpgradeWebSocket } from 'hono/ws';
import { agentSignalRequestSchema, isAgentPromptSignal } from '@puddle/shared';
import type { AdapterRegistry } from '../agents/registry.js';
import type { AccountStore } from '../db/stores/accounts.js';
import type { ProfileStateStore } from '../db/stores/profile-states.js';
import type { ProfileStore } from '../db/stores/profiles.js';
import type { ProjectStore } from '../db/stores/projects.js';
import type { RemovalStore } from '../db/stores/removals.js';
import type { LayoutStore } from '../db/stores/layouts.js';
import type { ScratchpadStore } from '../db/stores/scratchpad.js';
import type { SessionStore } from '../db/stores/sessions.js';
import type { RepoStore } from '../db/stores/repos.js';
import type { PuddlePaths } from '../paths.js';
import type { PortScanner } from '../ports/scanner.js';
import type { PtyManager } from '../pty/pty-manager.js';
import { profileAccessMiddleware } from '../security/profile-access.js';
import { bearerAuth, hostOriginGuard } from '../security/middleware.js';
import type { LeaseRegistry } from '../security/leases.js';
import { proxyRoutes } from '../proxy/http.js';
import type { ProxySocketTracker } from '../proxy/sockets.js';
import type { ConversationShare } from '../sessions/conversation-share.js';
import type { LoginAnswers } from '../agents/accounts/login-answers.js';
import type { ProfileSharedConfig } from '../agents/accounts/shared-config.js';
import type { AccountSkillInstaller } from '../agents/accounts/history-skill-installer.js';
import type { ConversationCatalogue } from '../sessions/conversation-catalogue.js';
import type { HistoryGrants } from '../security/history-grants.js';
import type { PeerGrants } from '../security/peer-grants.js';
import type { SessionService } from '../sessions/service.js';
import type { CompilationService } from '../compilation/service.js';
import type { LatexProvider } from '../latex/provider.js';
import type { WorktreeManager } from '../worktrees/manager.js';
import type { WsGateway } from '../ws/gateway.js';
import { ApiError, apiErrorBody } from './errors.js';
import type { HostAdmission } from '../host/lifecycle/admission.js';
import { parseBody } from './validate.js';
import { accountRoutes, type AccountRouteDeps } from './routes/accounts.js';
import { agentRoutes } from './routes/agents.js';
import { configRoutes } from './routes/config.js';
import type { NotebookKernels } from '../notebooks/kernels.js';
import { notebookRoutes } from './routes/execution/notebooks.js';
import { compilationRoutes } from './routes/execution/compilation.js';
import { fsRoutes } from './routes/fs.js';
import { hostRoutes } from './routes/host.js';
import { parityRoutes } from './routes/parity.js';
import { profileRoutes } from './routes/profiles.js';
import { projectRoutes } from './routes/projects.js';
import { chatProjectRoutes } from './routes/chat-projects.js';
import { projectMemoryRoutes } from './routes/projects-memory.js';
import { artifactChatRoutes } from './routes/artifacts.js';
import type { ArtifactChatDeps } from '../sessions/artifacts/chat.js';
import type { ProjectMemory } from '../project-memory/service.js';
import { repoRoutes } from './routes/repos.js';
import type { MarkerFileSync } from '../sessions/onboarding.js';
import { layoutRoutes } from './routes/layouts.js';
import { latexRoutes } from './routes/execution/latex.js';
import { scratchpadRoutes } from './routes/scratchpad.js';
import { sessionRoutes } from './routes/sessions.js';
import { continueCapacityRoutes } from './routes/continue-capacity.js';
import { versionRoutes } from './routes/version.js';
import { releaseNotesRoutes } from './routes/release-notes.js';
import { worktreeRoutes } from './routes/worktrees/worktrees.js';
import { puddlangRoutes } from './routes/execution/puddlang.js';
import type { PuddlangService } from '../puddlang/service.js';
import type { HuddleService } from '../huddle/control/service.js';
import { huddleAuthoringRoutes } from './routes/execution/huddle/authoring.js';
import type { HuddleExecutionService } from '../huddle/execution/service.js';
import { huddleExecutionRoutes } from './routes/execution/huddle/execution.js';
import type { TranscriptService } from '../sessions/transcript/service.js';
import type { HistoryImports } from '../history/import/coordinator.js';
import { profileDeletionHistory } from '../history/deletion.js';
import { historyImportRoutes } from './routes/history/imports.js';
import { historyArchiveRoutes } from './routes/history/archive.js';
import { historyContinuedRoutes, historyContinueRoutes } from './routes/history/continue.js';
import type { HistoryArchive } from '../history/archive/service.js';
import type { HistoryContinues } from '../history/continue/service.js';
import type { HistoryIndexService } from '../history/index/service.js';
import type { HistorySearch } from '../history/search-service.js';
import { historySearchRoutes } from './routes/history/search.js';
import { historyLinkRoutes } from './routes/history/links.js';
import { historySkillRoutes } from './routes/history/skill.js';
import { agentHistoryRoutes } from './routes/agent-history.js';
import { agentPeerRoutes, type PeerGuardDeps } from './routes/agent-peer/guard.js';
import { agentPeerChatRoutes, type PeerChatDeps } from './routes/agent-peer/chats.js';
import { agentPeerAskRoutes, type PeerAskRouteDeps } from './routes/agent-peer/asks.js';
import { agentPeerReadRoutes, type PeerReadDeps } from './routes/agent-peer/read.js';
import { agentPeerRelayRoutes, type PeerRelayRouteDeps } from './routes/agent-peer/relays.js';
import { agentPeerMoveRoutes, type PeerMoveRouteDeps } from './routes/agent-peer/move.js';
import { agentPeerReportRoutes, type PeerReportRouteDeps } from './routes/agent-peer/report.js';
import type { PeerControl } from '../peers/control.js';
import type { PeerMoves } from '../peers/move.js';

/** Everything the REST + WS surface needs; `api` is absent in narrow tests. */
export interface AppDeps {
  version: string;
  authority: LeaseRegistry;
  admission?: HostAdmission;
  api?: {
    paths: PuddlePaths;
    storage?: StorageMonitor;
    profiles: ProfileStore;
    accounts: AccountStore;
    repos: RepoStore;
    projects: ProjectStore;
    profileStates: ProfileStateStore;
    removals: RemovalStore;
    scratchpad: ScratchpadStore;
    layouts: LayoutStore;
    sessions: SessionStore;
    adapters: AdapterRegistry;
    ptys: PtyManager;
    worktrees: WorktreeManager;
    service: SessionService;
    share: ConversationShare;
    sharedConfig: ProfileSharedConfig;
    /** Kept login answers (D4), shared by parity and the account routes. */
    loginAnswers?: LoginAnswers;
    /** The login watch and Settings' re-check (K21) for the account routes. */
    logins?: AccountRouteDeps['logins'];
    catalogue: ConversationCatalogue;
    scanner: PortScanner;
    tracker: ProxySocketTracker;
    compilation: CompilationService;
    notebooks?: NotebookKernels;
    latex: LatexProvider;
    puddlang?: PuddlangService;
    huddles?: HuddleService;
    huddleExecution?: HuddleExecutionService;
    transcripts: TranscriptService;
    /** Claude app export imports and the deletion guard's history work (fork 87). */
    historyImports?: HistoryImports;
    /** Reads of the Claude app archive (fork 88). */
    historyArchive?: HistoryArchive;
    /** Continue operations (M16c). */
    historyContinues?: HistoryContinues;
    /** The search index's demand windows (M8b): deletion ends a profile's window. */
    historyIndex?: HistoryIndexService;
    /** Past-chat search (fork 89): deletion ends a profile's searches first. */
    historySearch?: HistorySearch;
    /**
     * Past-chat search grants (M12a): the settings PATCH and deletion end a
     * profile's tokens, and the search routes (M12b) look tokens up here.
     */
    historyGrants?: HistoryGrants;
    /** Peer grants (peer agents X10): profile deletion ends a profile's peer tokens. */
    peerGrants?: Pick<PeerGrants, 'endProfile'>;
    /** The agent peer routes (peer agents X11): the grant lookup and the stores the verbs read. */
    agentPeer?: {
      grants: PeerGuardDeps['grants'];
      runtimes: PeerGuardDeps['runtimes'];
      reads: PeerReadDeps;
      /** Start and status (peer agents X12). Absent: only the read verbs answer. */
      chats?: PeerChatDeps;
      /** Asks, waits and acknowledgement (peer agents X13). */
      asks?: PeerAskRouteDeps;
      /** The owner's "Stop chats this chat started" (peer agents X14). */
      owner?: Pick<PeerControl, 'ownerStop'>;
      /** Relay (peer agents X15). */
      relays?: PeerRelayRouteDeps;
      /** Report (peer agents X15). */
      reports?: PeerReportRouteDeps;
      /** Move, and the owner's cancel of one (peer agents X16). */
      moves?: PeerMoveRouteDeps & { moves: Pick<PeerMoves, 'move' | 'cancel' | 'note'> };
    };
    /**
     * Puddle's history skill copies (M14a): account creation and deletion, the
     * settings PATCH and profile deletion bring them up to date or settle them.
     */
    historySkill?: AccountSkillInstaller;
    /** Onboarding marker watchers, released before a Windows worktree prune. */
    onboarding?: Pick<MarkerFileSync, 'unwatch'>;
    /** Project memory's places, reads and writes (fork 97, M18a). */
    projectMemory?: ProjectMemory;
    /** Artifact chats (fork 98, artifacts and schedules A3). */
    artifactChats?: ArtifactChatDeps;
  };
  ws?: {
    gateway: WsGateway;
    upgradeWebSocket: UpgradeWebSocket;
  };
}

export function buildApp(deps: AppDeps): Hono {
  const app = new Hono();
  app.onError((err, c) => {
    if (isStorageFull(err)) {
      deps.api?.storage?.noteFailure(err);
      const failure = storageUnavailable();
      return c.json({ error: { code: failure.code, message: failure.message } }, 507);
    }
    if (err instanceof ApiError) {
      // Cast: Hono types statuses as literals; ours is a runtime value.
      return c.json(apiErrorBody(err), err.status as 400);
    }
    console.error('unhandled error:', err);
    return c.json({ error: { code: 'internal', message: 'internal error' } }, 500);
  });

  app.use('/api/*', hostOriginGuard());
  // A per-process, non-authorising marker for matching two SSH forwards.
  // The request still goes through bearer auth and must be rejected with 401.
  const instance = randomUUID();
  app.use('/api/version', async (c, next) => {
    await next();
    if (
      c.req.method === 'HEAD' &&
      c.res.status === 401 &&
      !c.req.header('origin') &&
      c.req.header('x-puddle-forward-probe') === '1'
    ) {
      c.header('x-puddle-instance', instance);
      c.header('cache-control', 'no-store');
    }
  });
  app.use('/api/*', bearerAuth(deps.authority));
  if (deps.api) app.use('/api/*', profileAccessMiddleware(deps.api));
  app.use('/api/*', compressJson);
  app.use('/api/*', revalidateJson);
  app.use('/api/*', async (c, next) => {
    // Version remains inspectable; private update control has its own authority.
    if (c.req.path === '/api/version' || !deps.admission) return next();
    return deps.admission.run(next);
  });
  app.route('/api/version', versionRoutes(deps.version));
  app.route('/api/release-notes', releaseNotesRoutes(deps.api?.paths.home, deps.version));

  if (deps.api) {
    const api = deps.api;
    if (api.storage) app.get('/api/storage', (c) => c.json(api.storage!.status()));
    const historyImports = api.historyImports;
    app.route(
      '/api/profiles',
      profileRoutes({
        ...api,
        ...(deps.admission ? { draining: () => deps.admission!.draining() } : {}),
        history: profileDeletionHistory({
          profilesDir: api.paths.profilesDir,
          removals: api.removals,
          ...(historyImports ? { historyImports } : {}),
          ...(api.historyContinues ? { historyContinues: api.historyContinues } : {}),
          ...(api.historyArchive ? { historyArchive: api.historyArchive } : {}),
          ...(api.historyIndex ? { historyIndex: api.historyIndex } : {}),
          ...(api.historySearch ? { historySearch: api.historySearch } : {}),
          ...(api.historyGrants ? { historyGrants: api.historyGrants } : {}),
          ...(api.peerGrants ? { peerGrants: api.peerGrants } : {}),
          ...(api.historySkill ? { historySkill: api.historySkill } : {}),
        }),
      }),
    );
    if (historyImports) app.route('/api/profiles', historyImportRoutes({ ...api, historyImports }));
    const historyArchive = api.historyArchive;
    if (historyArchive) {
      app.route('/api/profiles', historyArchiveRoutes({ ...api, historyArchive }));
      // The continue preflight (fork 95) and the operation (fork 96): local and SSH only.
      app.route('/api/profiles', historyContinueRoutes({ ...api, historyArchive }));
    }
    const historySearch = api.historySearch;
    if (historySearch) {
      app.route('/api/profiles', historySearchRoutes({ ...api, historySearch }));
      // Past-chat links (fork 90): resolves and conversation pages, owned by the search service.
      app.route('/api/profiles', historyLinkRoutes({ ...api, historySearch }));
    }
    app.route('/api/profiles', parityRoutes(api));
    // The history skill report (fork 94): local and SSH only, computed on each read.
    if (api.historySkill)
      app.route(
        '/api/profiles',
        historySkillRoutes({ profiles: api.profiles, historySkill: api.historySkill }),
      );
    const gateway = deps.ws?.gateway;
    app.route(
      '/api/accounts',
      accountRoutes({
        ...api,
        // A background usage read that ended reaches the browser as the account
        // change event, which makes it read the usage again (fork 66).
        ...(gateway ? { usageRefreshed: (account) => gateway.accountChanged(account) } : {}),
      }),
    );
    app.route('/api/agents', agentRoutes(api));
    app.route('/api/repos', repoRoutes(api));
    app.route('/api/projects', chatProjectRoutes(api));
    // Which chat a project continues (fork 96): one bounded read, local and SSH only.
    app.route('/api/projects', historyContinuedRoutes(api));
    // Project memory (fork 97): the places, one file's text and its replacement. Local and SSH only.
    if (api.projectMemory) app.route('/api/projects', projectMemoryRoutes(api.projectMemory));
    // Artifact chats (fork 98): one validated request starts a chat. Local and SSH only.
    if (api.artifactChats) app.route('/api/projects', artifactChatRoutes(api.artifactChats));
    app.route('/api/projects', projectRoutes(api));
    app.route('/api/scratchpad', scratchpadRoutes(api));
    app.route('/api/layouts', layoutRoutes(api));
    app.route(
      '/api/sessions',
      sessionRoutes({
        ...api,
        // The owner's list of the chats a chat started (X12): it shares the peer
        // stores, and names each child's open ask (X13) as the caller's `chats` does.
        ...(api.agentPeer?.chats
          ? {
              peers: {
                sessions: api.sessions,
                accounts: api.accounts,
                projects: api.projects,
                links: api.agentPeer.reads.links,
                ...(api.agentPeer.chats.asks ? { asks: api.agentPeer.chats.asks } : {}),
              },
              // "Stop chats this chat started" (X14) shares the caller's stop.
              ...(api.agentPeer.owner ? { peerControl: api.agentPeer.owner } : {}),
              // The owner's cancel of a chat's move (X16).
              ...(api.agentPeer.moves ? { peerMoves: api.agentPeer.moves.moves } : {}),
            }
          : {}),
      }),
    );
    // The chat's limit banner (fork 81): other accounts' capacity for the session's model.
    // A stale usage reading refreshes in the background, announced as for the usage route.
    app.route(
      '/api/sessions',
      continueCapacityRoutes({
        ...api,
        ...(gateway ? { usageRefreshed: (account) => gateway.accountChanged(account) } : {}),
      }),
    );
    app.route('/api/config', configRoutes(api));
    app.route('/api/compilation', compilationRoutes(api));
    if (api.notebooks) app.route('/api/notebooks', notebookRoutes(api.notebooks));
    app.route('/api/latex', latexRoutes(api));
    app.route('/api/fs', fsRoutes());
    app.route('/api/worktrees', worktreeRoutes(api));
    app.route('/api/host', hostRoutes(api));
    if (api.puddlang) app.route('/api/puddlang', puddlangRoutes(api.puddlang));
    if (api.huddles) app.route('/api/huddle', huddleAuthoringRoutes(api.huddles));
    if (api.huddleExecution) app.route('/api/huddle', huddleExecutionRoutes(api.huddleExecution));

    // Agent-hook status side-channel (SPEC §4): deliberately OUTSIDE /api —
    // the caller is a hook process on this host with no bearer token; the
    // per-session nonce (injected into the agent PTY env) is the auth. Same
    // Host/Origin discipline as everything else; never proxied by frontends.
    app.use('/agent-signal', hostOriginGuard());
    // Allow JSON escaping of a 256 KiB reply without unbounded hook bodies.
    app.use('/agent-signal', bodyLimit({ maxSize: 2 * 1024 * 1024 }));
    app.post('/agent-signal', async (c) => {
      const release = deps.admission?.enter();
      try {
        const body = await parseBody(c, agentSignalRequestSchema);
        // Prompt hooks report to runtime owners only. Legacy ownership keeps no
        // prompt state, and the helper ignores the 404.
        const accepted = isAgentPromptSignal(body)
          ? false
          : 'state' in body
            ? api.service.signalAgentStatus(body.nonce, body.state)
            : 'turn_id' in body
              ? api.service.signalAgentTurn(body)
              : await api.service.signalAgentLifecycle(body);
        if (!accepted) {
          throw ApiError.notFound('signal', 'nonce');
        }
        return c.body(null, 204);
      } finally {
        release?.();
      }
    });

    // Agent past-chat search (M12b, SPEC §6): outside /api like /agent-signal.
    // The caller is a skill script holding a history grant's token. The routes
    // run their own Host, Origin, token and query checks, refuse every Origin
    // and answer every reply themselves; no frontend or connector forwards them.
    if (api.historySearch && api.historyGrants)
      app.route(
        '/agent-history',
        agentHistoryRoutes({
          grants: api.historyGrants,
          ...(deps.admission ? { admission: deps.admission } : {}),
          historySearch: api.historySearch,
        }),
      );

    // Agent peer routes (peer agents X11, SPEC §6): outside /api like
    // /agent-history. The caller is the pinned peer helper holding a peer
    // grant's token. The guard runs its own Host, Origin, token, helper, scope,
    // body and flood checks and answers every reply itself; no frontend or
    // connector forwards them.
    if (api.agentPeer) {
      const peer = api.agentPeer;
      app.route(
        '/agent-peer',
        agentPeerRoutes(
          {
            grants: peer.grants,
            runtimes: peer.runtimes,
            ...(deps.admission ? { admission: deps.admission } : {}),
          },
          [
            ...agentPeerReadRoutes(peer.reads),
            ...(peer.chats ? agentPeerChatRoutes(peer.chats) : []),
            ...(peer.asks ? agentPeerAskRoutes(peer.asks) : []),
            ...(peer.relays ? agentPeerRelayRoutes(peer.relays) : []),
            ...(peer.reports ? agentPeerReportRoutes(peer.reports) : []),
            ...(peer.moves ? agentPeerMoveRoutes(peer.moves) : []),
          ],
        ),
      );
    }

    // Tier-2 reverse proxy (SPEC §2/§9). Host/Origin guard, then the /proxy auth
    // (bearer/cookie/one-shot query param), then the router — all BEFORE the
    // static catch-all below. WebSocket handshakes are owned by the raw upgrade
    // listener wired in daemon.ts; this router only serves plain HTTP forwards.
    app.use('/proxy/*', hostOriginGuard());
    app.use('/proxy/*', bearerAuth(deps.authority));
    app.route('/proxy', proxyRoutes(api));
  }

  if (deps.ws) {
    const { gateway, upgradeWebSocket } = deps.ws;
    app.use('/ws', hostOriginGuard()); // token auth is the first WS message
    app.get(
      '/ws',
      upgradeWebSocket(() => gateway.connection()),
    );
  }

  // Headless API server (Phase 6): the CLI serves the web UI; unmatched
  // routes 404 here by design.
  return app;
}
