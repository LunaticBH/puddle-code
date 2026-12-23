import { RuntimeStore } from '../../src/db/stores/runtimes.js';
import type { StorageMonitor } from '../../src/storage/monitor.js';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Account } from '@puddle/shared';
import type { AgentAdapter, ContinueSeed } from '../../src/agents/adapter.js';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { ProfileSharedConfig } from '../../src/agents/accounts/shared-config.js';
import { AccountPreLaunch } from '../../src/sessions/pre-launch.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { AccountStore } from '../../src/db/stores/accounts.js';
import { EventStore } from '../../src/db/stores/events.js';
import { ProfileStore } from '../../src/db/stores/profiles.js';
import { ProjectStore } from '../../src/db/stores/projects.js';
import { RemovalStore } from '../../src/db/stores/removals.js';
import { RepoStore } from '../../src/db/stores/repos.js';
import { LayoutStore } from '../../src/db/stores/layouts.js';
import { ScratchpadStore } from '../../src/db/stores/scratchpad.js';
import { SessionStore } from '../../src/db/stores/sessions.js';
import { ConversationStore } from '../../src/db/stores/conversations.js';
import { KeyedMutex } from '../../src/git/mutex.js';
import { LogStore } from '../../src/logs/log-store.js';
import { ensureHome, resolvePaths } from '../../src/paths.js';
import { PortScanner } from '../../src/ports/scanner.js';
import { PtyManager } from '../../src/pty/pty-manager.js';
import type { ShellHooks } from '../../src/pty/shell-hooks.js';
import { ConversationShare } from '../../src/sessions/conversation-share.js';
import { MarkerFileSync } from '../../src/sessions/onboarding.js';
import { SessionService, type SessionServiceDeps } from '../../src/sessions/service.js';
import { WorktreeManager } from '../../src/worktrees/manager.js';
import { initRepo } from './git-fixtures.js';
import { FAKE_CONTINUE_SEED } from './fake-continue-seed.js';
import { fakeStoreKey, withNodeFakeAgent } from './node-fake-agent.js';

/**
 * A deterministic agent for tests: bash echoing its launch/resume arguments,
 * then `cat`-ing stdin back. READY lines drive the waiting_input detector.
 *
 * `{ binary }` overrides the executable, so a test can register an adapter whose
 * CLI is guaranteed absent from PATH.
 *
 * With `{ share: true }` the agent also writes a real conversation store —
 * `<config>/projects/<key>/<ref>.jsonl` plus `<config>/todos/<ref>.json` — and
 * gains the conversationShare hooks, so the adoption/mirror/archive paths are
 * exercisable without a real claude. The default (no options) is unchanged so
 * the rest of the suite keeps its simple marker-based conversation model.
 */
export function fakeAdapter(opts: FakeAdapterOptions = {}): AgentAdapter {
  // Windows has no bash Puddle may rely on (bare `bash` can even be the WSL
  // launcher), so there the same fake runs as one Node script.
  return process.platform === 'win32'
    ? withNodeFakeAgent(bashFakeAdapter(opts), opts)
    : bashFakeAdapter(opts);
}

export interface FakeAdapterOptions {
  share?: boolean;
  binary?: string;
  /** Hold back the first PTY output so tests can exercise `starting`. */
  startDelayMs?: number;
  /** Distinct id, for tests needing two agent types (e.g. cross-agent hand-off). */
  id?: string;
  /** Renders a transcript; absent exercises the hand-off's PTY-log fallback. */
  exportTranscript?: AgentAdapter['exportTranscript'];
  /** Declares continueSeed: true for FAKE_CONTINUE_SEED, or a given seed (refusal tests). Absent → no hook. */
  continueSeed?: true | ContinueSeed;
  /** Project memory places (M18a), from `test/helpers/project-memory.ts`. Absent → no hook. */
  memoryPlaces?: AgentAdapter['memoryPlaces'];
}

/** The POSIX fake: bash scripts echoing their arguments. */
function bashFakeAdapter(opts: FakeAdapterOptions): AgentAdapter {
  const seed = opts.continueSeed === true ? FAKE_CONTINUE_SEED : opts.continueSeed;
  const base: AgentAdapter = {
    id: opts.id ?? 'fake',
    displayName: opts.id === undefined ? 'Fake Agent' : `Fake Agent ${opts.id}`,
    // `bash` is always on PATH; override with a name that is not, to exercise
    // the agent_not_installed guard.
    binary: opts.binary ?? 'bash',
    capabilities: {
      resume: true,
      presetSessionId: true,
      skipPermissions: true,
      migratableSessions: false,
    },
    env: (account) => ({ FAKE_CONFIG_DIR: account.config_dir }),
    importConfigDir: async (sourceDir, configDir) => {
      await cp(sourceDir, configDir, { recursive: true });
    },
    // "Credentials" are a marker file — lets tests exercise both outcomes.
    checkLoggedIn: async (account) => existsSync(join(account.config_dir, 'creds.json')),
    // A usage.json marker lets tests assert the token passthrough.
    usageStats: (account) => {
      const file = join(account.config_dir, 'usage.json');
      return existsSync(file)
        ? (JSON.parse(readFileSync(file, 'utf8')) as ReturnType<
            NonNullable<AgentAdapter['usageStats']>
          >)
        : null;
    },
    launchArgs: (o) => [
      '-c',
      `${opts.startDelayMs ? `sleep ${opts.startDelayMs / 1000}; ` : ''}` +
        'echo "LAUNCH skip=$1"; echo "PROMPT<<$2>>"; echo READY; cat',
      'bash',
      String(o.skipPermissions),
      o.prompt ?? '',
    ],
    resumeArgs: (ref, o) => [
      '-c',
      // ENVPROBE/CFG surface the spawn env, so tests can assert captured-env
      // injection and adapter-env precedence without inspecting the process.
      'echo "RESUME ref=$1 skip=$2"; echo "PROMPT<<$3>>"; echo "ENVPROBE<<$CAPTURED_PROBE>>"; echo "CFG<<$FAKE_CONFIG_DIR>>"; echo READY; cat',
      'bash',
      ref,
      String(o.skipPermissions),
      o.prompt ?? '',
    ],
    loginArgs: () => ['-c', 'echo LOGIN-OK'],
    resolveSessionRef: async (o, account) => {
      const ref = `fake-ref-${o.sessionId}`;
      // A marker per conversation makes hasConversation truthful for tests.
      writeFileSync(join(account.config_dir, `conv-${ref}`), '');
      return ref;
    },
    hasConversation: (ref, account) => existsSync(join(account.config_dir, `conv-${ref}`)),
    // The agent "names" its session by writing `title-<ref>` in its config dir;
    // lets tests exercise the default-name (agent_title) refresh + broadcast.
    sessionTitle: (ref, account) => {
      const file = join(account.config_dir, `title-${ref}`);
      return existsSync(file) ? readFileSync(file, 'utf8').trim() || null : null;
    },
    discoverSessionRef: (_worktreePath, account) => {
      const file = join(account.config_dir, 'discovered-ref');
      return existsSync(file) ? readFileSync(file, 'utf8').trim() : null;
    },
    statusPatterns: { waitingInput: [/READY/], busy: [/BUSY-MARKER/] },
    ...(opts.exportTranscript ? { exportTranscript: opts.exportTranscript } : {}),
    ...(seed ? { continueSeed: () => seed } : {}),
    ...(opts.memoryPlaces ? { memoryPlaces: opts.memoryPlaces } : {}),
  };
  if (!opts.share) return base;

  // A bash script writing a real per-conversation store dir; the trailing
  // `read` loop appends PTY input to the JSONL so adoption's moved-inode
  // property (canonical file grows through the symlink) is observable.
  const launch = [
    'd="$FAKE_CONFIG_DIR/projects/$2"',
    'mkdir -p "$d" "$FAKE_CONFIG_DIR/todos"',
    'printf \'{"cwd":"%s"}\\n\' "$PWD" > "$d/$3.jsonl"',
    'printf \'[]\' > "$FAKE_CONFIG_DIR/todos/$3.json"',
    'echo "LAUNCH skip=$1"',
    'echo READY',
    'while IFS= read -r l; do printf \'%s\\n\' "$l" >> "$d/$3.jsonl"; done',
  ].join('; ');
  const resume = [
    'd="$FAKE_CONFIG_DIR/projects/$3"',
    'mkdir -p "$d" "$FAKE_CONFIG_DIR/todos"',
    'echo "RESUME ref=$1 skip=$2"',
    'echo READY',
    'while IFS= read -r l; do printf \'%s\\n\' "$l" >> "$d/$1.jsonl"; done',
  ].join('; ');
  const projectsScan = (ref: string, account: Account): string | null => {
    const projects = join(account.config_dir, 'projects');
    if (!existsSync(projects)) return null;
    for (const dir of readdirSync(projects)) {
      if (existsSync(join(projects, dir, `${ref}.jsonl`))) return join(projects, dir);
    }
    return null;
  };
  return {
    ...base,
    launchArgs: (o) => [
      '-c',
      launch,
      'bash',
      String(o.skipPermissions),
      fakeStoreKey(o.worktreePath),
      `fake-ref-${o.sessionId}`,
    ],
    resumeArgs: (ref, o) => [
      '-c',
      resume,
      'bash',
      ref,
      String(o.skipPermissions),
      fakeStoreKey(o.worktreePath),
    ],
    // The JSONL is the source of truth here — no separate conv marker.
    resolveSessionRef: async (o) => `fake-ref-${o.sessionId}`,
    hasConversation: (ref, account) => projectsScan(ref, account) !== null,
    conversationShare: {
      storeParent: (account) => join(account.config_dir, 'projects'),
      locateStoreDir: (ref, account) => projectsScan(ref, account),
      sessionFiles: (ref, storeDir, account) => ({
        inStore: [join(storeDir, `${ref}.jsonl`)],
        perAccount: [join(account.config_dir, 'todos', `${ref}.json`)],
      }),
    },
  };
}

export interface Fixture {
  paths: ReturnType<typeof resolvePaths>;
  stores: {
    profiles: ProfileStore;
    accounts: AccountStore;
    repos: RepoStore;
    projects: ProjectStore;
    sessions: SessionStore;
    runtimes: RuntimeStore;
    conversations: ConversationStore;
    events: EventStore;
    removals: RemovalStore;
    scratchpad: ScratchpadStore;
    layouts: LayoutStore;
  };
  logs: LogStore;
  ptys: PtyManager;
  scanner: PortScanner;
  worktrees: WorktreeManager;
  service: SessionService;
  share: ConversationShare;
  sharedConfig: ProfileSharedConfig;
  adapters: AdapterRegistry;
  onboarding: MarkerFileSync;
  ids: { profile: string; account: number; repo: number; project: string; account2?: number };
  repoPath: string;
}

/** Full daemon wiring (minus HTTP/WS) on a temp home with a real git repo. */
export function fixture(
  opts: {
    quietMs?: number;
    storage?: StorageMonitor;
    share?: boolean;
    titleRefreshMs?: number;
    shellHooks?: ShellHooks;
    /** Adapter executable; pass a name absent from PATH to test the install guard. */
    agentBinary?: string;
    /** Hold back the fake agent's first output, for `starting` status tests. */
    agentStartDelayMs?: number;
    /** Primary adapter override for adapter-contract/session-ref tests. */
    adapter?: AgentAdapter;
    runtimeLauncher?: SessionServiceDeps['runtimeLauncher'];
    /** The runtime owners' open prompts, as the reconciler would report them. */
    runtimePendingPrompt?: SessionServiceDeps['runtimePendingPrompt'];
    /** The host platform the session service decides by; the real one by default. */
    platform?: NodeJS.Platform;
    /** Windows: a stand-in for the PowerShell language-mode probe. */
    powershellLanguage?: SessionServiceDeps['powershellLanguage'];
    /**
     * Registers a second agent type ('fake2') with its own account, for
     * cross-agent hand-off. Its `exportTranscript` is provided, so the primary
     * 'fake' agent (which has none) exercises the PTY-log fallback.
     */
    secondAgent?: boolean;
    /** Kept login answers for the guard before a launch (D4); absent → checked live each time. */
    loginAnswers?: SessionServiceDeps['loginAnswers'];
    /** The conversation's last turn, for a switch by hand (K1); absent → never read. */
    lastTurn?: SessionServiceDeps['lastTurn'];
    /** Whether a conversation gained a record, for a failed switch (K2); absent → never known. */
    conversationActivity?: SessionServiceDeps['conversationActivity'];
    /** The owner's use of a session, which withdraws a second decision (K13); absent → none. */
    ownerActivity?: SessionServiceDeps['ownerActivity'];
    /** The owner taking over a chat another chat started (peer agents X17); absent → none. */
    peerTakeover?: SessionServiceDeps['peerTakeover'];
    /** Independent runtime controls (prompt answers, stops); absent → none. */
    runtimeControls?: SessionServiceDeps['runtimeControls'];
    /** The selected owner's launch snapshot, as the runtime store would read it (K23). */
    runtimePriorRefs?: SessionServiceDeps['runtimePriorRefs'];
    /** A sibling placement's launch snapshot for the capture rule (K23 review). */
    runtimeRivalSnapshot?: SessionServiceDeps['runtimeRivalSnapshot'];
    /** Shorter capture delays for an agent its launch snapshot identifies (K23 review). */
    snapshotCaptureDelays?: SessionServiceDeps['snapshotCaptureDelays'];
    /** The primary fake agent's continueSeed (M16b, M16d). Absent → none. */
    continueSeed?: FakeAdapterOptions['continueSeed'];
    /** The primary fake agent's memoryPlaces hook (M18a). Absent → none. */
    memoryPlaces?: FakeAdapterOptions['memoryPlaces'];
  } = {},
): Fixture {
  const paths = resolvePaths(mkdtempSync(join(tmpdir(), 'puddle-home-')));
  ensureHome(paths);
  const db = openDatabase(paths.dbFile);
  const stores = {
    profiles: new ProfileStore(db),
    accounts: new AccountStore(db),
    repos: new RepoStore(db),
    projects: new ProjectStore(db),
    sessions: new SessionStore(db),
    runtimes: new RuntimeStore(db),
    conversations: new ConversationStore(db),
    events: new EventStore(db),
    removals: new RemovalStore(db),
    scratchpad: new ScratchpadStore(db),
    layouts: new LayoutStore(db),
  };
  const logs = new LogStore(paths.logsDir, 256 * 1024);
  const ptys = new PtyManager(logs);
  const scanner = new PortScanner({ ptys });
  const worktrees = new WorktreeManager({
    paths,
    storage: opts.storage,
    mutex: new KeyedMutex(),
    repos: stores.repos,
    sessions: stores.sessions,
    runtimes: stores.runtimes,
  });
  const onboarding = new MarkerFileSync({
    repos: stores.repos,
    events: stores.events,
    sessions: stores.sessions,
  });
  const adapters = new AdapterRegistry([
    opts.adapter ??
      fakeAdapter({
        share: opts.share,
        binary: opts.agentBinary,
        startDelayMs: opts.agentStartDelayMs,
        continueSeed: opts.continueSeed,
        memoryPlaces: opts.memoryPlaces,
      }),
    ...(opts.secondAgent
      ? [
          fakeAdapter({
            id: 'fake2',
            binary: opts.agentBinary,
            exportTranscript: async (ref) => `## User\n\nfake2 transcript for ${ref}`,
          }),
        ]
      : []),
  ]);
  const share = new ConversationShare({
    accounts: stores.accounts,
    adapters,
    paths,
    mutex: new KeyedMutex(),
    events: stores.events,
  });
  const sharedConfig = new ProfileSharedConfig({
    accounts: stores.accounts,
    adapters,
    profiles: stores.profiles,
    paths,
    mutex: new KeyedMutex(),
  });
  const service = new SessionService({
    ...stores,
    preLaunch: new AccountPreLaunch({
      paths,
      profiles: stores.profiles,
      sessions: stores.sessions,
      runtimes: stores.runtimes,
      sharedConfig,
    }),
    accountPaths: paths,
    runtimeLauncher: opts.runtimeLauncher,
    runtimePendingPrompt: opts.runtimePendingPrompt,
    platform: opts.platform,
    powershellLanguage: opts.powershellLanguage,
    storage: opts.storage,
    storagePaths: [paths.home, paths.logsDir, paths.worktreesDir],
    worktrees,
    ptys,
    adapters,
    logs,
    onboarding,
    share,
    shellHooks: opts.shellHooks,
    statusQuietMs: opts.quietMs ?? 150,
    titleRefreshMs: opts.titleRefreshMs,
    ...(opts.loginAnswers ? { loginAnswers: opts.loginAnswers } : {}),
    ...(opts.lastTurn ? { lastTurn: opts.lastTurn } : {}),
    ...(opts.conversationActivity ? { conversationActivity: opts.conversationActivity } : {}),
    ...(opts.ownerActivity ? { ownerActivity: opts.ownerActivity } : {}),
    ...(opts.peerTakeover ? { peerTakeover: opts.peerTakeover } : {}),
    ...(opts.runtimeControls ? { runtimeControls: opts.runtimeControls } : {}),
    ...(opts.runtimePriorRefs ? { runtimePriorRefs: opts.runtimePriorRefs } : {}),
    ...(opts.runtimeRivalSnapshot ? { runtimeRivalSnapshot: opts.runtimeRivalSnapshot } : {}),
    ...(opts.snapshotCaptureDelays ? { snapshotCaptureDelays: opts.snapshotCaptureDelays } : {}),
  });

  const repoPath = initRepo();
  const profile = stores.profiles.create({ name: 'alice', branch_prefix: 'alice/' });
  const primaryAgentType = opts.adapter?.id ?? 'fake';
  const configDir = paths.accountConfigDir(profile.id, primaryAgentType, 'personal');
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, 'creds.json'), '{}'); // fake adapter's logged-in marker
  const account = stores.accounts.create({
    profile_id: profile.id,
    agent_type: primaryAgentType,
    label: 'personal',
    config_dir: configDir,
    skip_permissions_default: false,
  });
  let account2: number | undefined;
  if (opts.secondAgent) {
    const dir2 = paths.accountConfigDir(profile.id, 'fake2', 'personal');
    mkdirSync(dir2, { recursive: true });
    writeFileSync(join(dir2, 'creds.json'), '{}'); // logged-in marker
    account2 = stores.accounts.create({
      profile_id: profile.id,
      agent_type: 'fake2',
      label: 'personal',
      config_dir: dir2,
      skip_permissions_default: false,
    }).id;
  }
  const repo = stores.repos.create({
    path: repoPath,
    default_base_branch: 'main',
    onboarding_notes: 'always run make setup',
    fetch_enabled: true,
  });
  const project = stores.projects.create({
    profile_id: profile.id,
    repo_id: repo.id,
    name: 'demo',
  });
  const made: Fixture = {
    paths,
    stores,
    logs,
    ptys,
    scanner,
    worktrees,
    service,
    share,
    sharedConfig,
    adapters,
    onboarding,
    repoPath,
    ids: { profile: profile.id, account: account.id, repo: repo.id, project: project.id, account2 },
  };
  openFixtures.set(made, db);
  return made;
}

/** The database each fixture opened, for `disposeFixture`. */
const openFixtures = new WeakMap<Fixture, Db>();

/** The fixture's own database, for stores the fixture does not make (peer links). */
export function fixtureDatabase(f: Fixture): Db {
  const db = openFixtures.get(f);
  if (!db) throw new Error('Fixture database is closed');
  return db;
}

/**
 * Ends a fixture that started no PTY: shuts the session service down, closes
 * its database and removes the temporary home and repository it made. A second
 * call does nothing harmful.
 */
export function disposeFixture(f: Fixture): void {
  f.service.beginShutdown();
  f.onboarding.dispose();
  const db = openFixtures.get(f);
  openFixtures.delete(f);
  db?.close();
  rmSync(f.paths.home, { recursive: true, force: true });
  rmSync(f.repoPath, { recursive: true, force: true });
}

export async function waitFor(cond: () => boolean, ms = 30000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}
