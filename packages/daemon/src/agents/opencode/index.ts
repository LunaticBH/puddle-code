import { prepareOpenCodeInteractive } from './control.js';
import { prepareOpenCodeHeadless } from './headless.js';
import { authListShowsProvider } from './auth-list.js';
import { existsSync, mkdirSync, type Dirent } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { agentEnv, execAgent } from '../agent-process.js';
import type { AgentAdapter } from '../adapter.js';
import { matchesAgentProcess } from '../process-match.js';
import { sameNativeCwd } from '../native-cwd.js';
import { installOpenCodePlugin, OPENCODE_PLUGIN_SOURCE } from './plugin.js';
import { lifecycleVersionAtLeast } from '../lifecycle-version.js';
import { OPENCODE_V2_PLUGIN_SOURCE } from './v2-plugin.js';
import { OPENCODE_V2_TURNS_SOURCE } from './v2-turns.js';
import { openCodeDatabaseSessions } from './store.js';

/** Subdirectories of the account config dir that back opencode's XDG roots. */
const CONFIG_HOME = 'config';
const DATA_HOME = 'data';
const CACHE_HOME = 'cache';
const STATE_HOME = 'state';
const SESSION_START_WINDOW_MS = 5 * 60 * 1000;
const METADATA_CONCURRENCY = 32;
/** auth.json at or below this size holds no provider (checkLoggedIn). */
const EMPTY_AUTH_STORE_MAX_BYTES = 16;

/**
 * OpenCode adapter.
 *
 * Verified against opencode 1.18.10 (2026-07-31) with `--help` and
 * `opencode debug paths` on a scratch install:
 * - **Isolation is XDG-based, and needs four variables.** opencode splits its
 *   state across `~/.config/opencode`, `~/.local/share/opencode` (which holds
 *   `auth.json` AND the session store), `~/.cache/opencode` and
 *   `~/.local/state/opencode`. `debug paths` confirms `XDG_CONFIG_HOME`,
 *   `XDG_DATA_HOME`, `XDG_CACHE_HOME` and `XDG_STATE_HOME` relocate all of them.
 *   **`OPENCODE_CONFIG_DIR` relocates NOTHING** — verified: with it set, every
 *   reported path stayed at the real `~/…`. It is for agent/command/plugin
 *   discovery only and is useless for account isolation, so it is not used here.
 * - Caveat: `XDG_CONFIG_HOME` is not opencode-specific, so git commands the
 *   agent runs no longer see `$XDG_CONFIG_HOME/git/*`. Verified that identity
 *   survives — `user.name`/`user.email` come from `~/.gitconfig`, which is
 *   HOME-based — but a user's XDG-located global gitignore will not apply
 *   inside opencode sessions. Accepted: credential isolation matters more.
 * - `--auto` = "auto-approve permissions that are not explicitly denied
 *   (dangerous!)", so `skipPermissions: true`. SPEC §5 previously said
 *   opencode's permissions were "configured rather than flagged"; that is out
 *   of date and has been corrected.
 * - `-s/--session <id>` continues a session, `-c/--continue` the last one, and
 *   `--prompt <text>` seeds the first message. Session ids are `ses_`-prefixed
 *   and minted by opencode, so `presetSessionId: false`.
 * - Auth is `opencode providers`, aliased **`auth`**: `auth login` / `auth list`
 *   / `auth logout`. checkLoggedIn treats "at least one provider" as
 *   authenticated: auth.json's file metadata first, then `auth list`'s own
 *   counts, which include environment providers (K21 and its review, see there).
 * - `opencode export <sessionID>` emits the session as JSON — a first-class
 *   transcript source, so exportTranscript shells out rather than parsing the
 *   on-disk store.
 * - Puddle's managed plugin consumes top-level session lifecycle/status
 *   events. A session carrying parentID is a child and never changes the live
 *   Puddle placement; keep the real-agent cases in docs/acceptance pinned when
 *   upgrading beyond 1.18.10.
 *
 * No `conversationShare`: sessions are per-project JSON files under the data
 * dir rather than per-conversation directories, so the Workstream S store model
 * does not apply and `migratableSessions` is false.
 */
export const opencode: AgentAdapter = {
  runtimeAssets: () => ({
    'puddle-sync.mjs': OPENCODE_PLUGIN_SOURCE,
    'puddle-sync-v2.mjs': OPENCODE_V2_PLUGIN_SOURCE,
    'puddle-sync-v2-turns.mjs': OPENCODE_V2_TURNS_SOURCE,
  }),
  scriptedTurns: true,
  prepareHeadlessLaunch: prepareOpenCodeHeadless,
  prepareLifecycleLaunch: prepareOpenCodeInteractive,
  id: 'opencode',
  displayName: 'OpenCode',
  binary: 'opencode',
  matchesProcess: (command) =>
    matchesAgentProcess(command, 'opencode', ['opencode-ai/bin/opencode']),
  capabilities: {
    resume: true,
    presetSessionId: false,
    skipPermissions: true,
    migratableSessions: false,
  },

  env(account) {
    return xdgEnv(account.config_dir);
  },

  prepareConfigDir(configDir) {
    // opencode creates its own <root>/opencode subdirs; the XDG roots must exist.
    for (const sub of [CONFIG_HOME, DATA_HOME, CACHE_HOME, STATE_HOME]) {
      mkdirSync(join(configDir, sub), { recursive: true });
    }
    installOpenCodePlugin(configDir);
  },

  reconcileConfigDir(account) {
    installOpenCodePlugin(account.config_dir);
  },

  launchArgs(opts) {
    return [
      ...(opts.commandArgs ?? []),
      ...(opts.skipPermissions ? ['--auto'] : []),
      ...(opts.prompt !== undefined ? ['--prompt', opts.prompt] : []),
    ];
  },

  resumeArgs(ref, opts) {
    return [
      ...(opts.commandArgs ?? []),
      '--session',
      ref,
      ...(opts.skipPermissions ? ['--auto'] : []),
      ...(opts.prompt !== undefined ? ['--prompt', opts.prompt] : []),
    ];
  },

  loginArgs() {
    // Deliberately NOT the bare TUI (unlike claude-code/codex/gemini-cli,
    // decision 2026-08-06): `auth login` is opencode's own interactive
    // provider picker, renders entirely in the PTY, and exits cleanly on its
    // own once the credential is saved — exactly what the login dialogue
    // wants, with no REPL to escape from.
    return ['auth', 'login'];
  },

  loginEvidence(account) {
    // The same store checkLoggedIn looks at, by metadata only (K21).
    return [join(dataDir(account.config_dir), 'auth.json')];
  },

  async checkLoggedIn(account) {
    // Puddle never opens the credential store (SPEC §2). Through 0.5.13 this
    // read and parsed auth.json. First its file metadata (K21): opencode keeps
    // its provider map as JSON in auth.json, so a store with no provider is
    // `{}`, and the shortest entry, `{"a":{"type":"api","key":""}}`, is 29
    // bytes. A larger regular file is a stored provider, with no process.
    try {
      const store = await stat(join(dataDir(account.config_dir), 'auth.json'));
      if (store.isFile() && store.size > EMPTY_AUTH_STORE_MAX_BYTES) return true;
    } catch {
      // No store yet, or unreadable metadata: OpenCode's own list decides.
    }
    // Then OpenCode's own status (K21 review): `auth list` also counts the
    // providers it finds in the environment the daemon passes on, which work
    // with no stored credential (`auth-list.ts`). Neither the store layout nor
    // this output was checked against a live CLI in this work (no agent binary
    // runs here, 2026-12-13). A list that did not answer rejects, so callers
    // leave the stored flag alone. The caught error holds the output: it is
    // never rethrown.
    let stdout: string;
    try {
      ({ stdout } = await execAgent('opencode', ['auth', 'list'], {
        env: agentEnv(xdgEnv(account.config_dir)),
        timeout: 15_000,
      }));
    } catch {
      throw new Error('opencode auth list did not answer');
    }
    return authListShowsProvider(stdout);
  },

  async existingSessionRefs(worktreePath, account) {
    return new Set(
      (await sessionsFor(account.config_dir, worktreePath)).map((session) => session.id),
    );
  },

  async resolveSessionRef(opts, account, excludeRefs = new Set()) {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const ref = await newestSessionId(account.config_dir, opts.worktreePath, excludeRefs);
      if (ref !== null) return ref;
      if (Date.now() >= deadline) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    // Unresolved placeholder: the coordinator does not persist it and retries
    // on status/title refreshes (with resume recovery as the final backstop).
    return opts.sessionId;
  },

  async discoverSessionRef(worktreePath, account, context) {
    const candidates = (await sessionsFor(account.config_dir, worktreePath)).filter(
      (session) => !context?.excludeRefs?.has(session.id),
    );
    if (context === undefined) return candidates[0]?.id ?? null;
    return sessionBornFor(candidates, context.nativeCreatedAt ?? context.createdAt)?.id ?? null;
  },

  async hasConversation(ref, account) {
    const native = await openCodeDatabaseSessions(account.config_dir, { ref });
    if (native?.some((session) => session.id === ref && session.parentID === null)) return true;
    return (await sessionsFor(account.config_dir)).some((session) => session.id === ref);
  },

  async sessionRefMatches(ref, context, account) {
    return (
      sessionBornFor(
        (await sessionsFor(account.config_dir, context.worktreePath)).filter(
          (candidate) => !context.excludeRefs?.has(candidate.id),
        ),
        context.nativeCreatedAt ?? context.createdAt,
      )?.id === ref
    );
  },

  async exportTranscript(ref, account) {
    try {
      const { stdout } = await execAgent('opencode', ['export', ref], {
        env: agentEnv(xdgEnv(account.config_dir)),
        timeout: 30_000,
        maxBuffer: 32 * 1024 * 1024,
      });
      return renderExport(stdout);
    } catch {
      return ''; // caller falls back to the PTY log tail
    }
  },

  conversationDiscovery: {
    watchRoots: (account) => {
      const root = dataDir(account.config_dir);
      // SQLite accounts have no JSON directory: watching that missing path
      // would unnecessarily force the catalogue into timer-based fallback.
      return existsSync(join(root, 'opencode.db'))
        ? [root]
        : [join(root, 'storage', 'session'), root];
    },
    discover: async (account) =>
      (await allSessions(account.config_dir, true))
        .filter((session) => session.parentID === null)
        .map((session) => ({
          ref: session.id,
          cwd: session.directory,
          title: session.title,
          parentRef: session.parentRef ?? null,
          createdAt: session.createdAt === null ? null : new Date(session.createdAt).toISOString(),
          updatedAt: new Date(session.updatedAt).toISOString(),
          lastPromptAt: session.lastPromptAt,
        })),
  },
  lifecycleSignals: true,
  checkLifecycleSupport: async () =>
    ((await lifecycleVersionAtLeast('opencode', ['--version'], [2, 2, 5])) &&
      !(await lifecycleVersionAtLeast('opencode', ['--version'], [3, 0, 0]))) ||
    (!(await lifecycleVersionAtLeast('opencode', ['--version'], [2, 0, 0])) &&
      (await lifecycleVersionAtLeast('opencode', ['--version'], [1, 18, 10]))),

  /**
   * UNVERIFIED against a live session (opencode needs a configured provider to
   * reach its composer). Confirm via docs/acceptance/phase-7-agents.md and
   * correct here — opencode has no hook side-channel, so these are its only
   * status driver.
   */
  statusPatterns: {
    waitingInput: [/esc\s+interrupt/i, /^\s*>\s*$/m],
    busy: [/working/i, /thinking/i],
  },
};

/** The four XDG roots, all under the account's puddle-owned config dir. */
function xdgEnv(configDir: string): Record<string, string> {
  return {
    XDG_CONFIG_HOME: join(configDir, CONFIG_HOME),
    XDG_DATA_HOME: join(configDir, DATA_HOME),
    XDG_CACHE_HOME: join(configDir, CACHE_HOME),
    XDG_STATE_HOME: join(configDir, STATE_HOME),
  };
}

/** opencode's own data root inside the account dir. */
function dataDir(configDir: string): string {
  return join(configDir, DATA_HOME, 'opencode');
}

/**
 * Newest session id recorded for `worktreePath`.
 *
 * The store lives under `<data>/opencode/storage/session/<project>/<ses_*>.json`.
 * The exact project keying is opencode's own and is not reproduced here: every
 * session file is read and matched on the directory it records, so a layout
 * change costs a scan rather than a wrong answer. Returns null when nothing
 * matches — including when the layout is not what this expects, which the
 * acceptance script exists to catch.
 */
export interface StoredSession {
  id: string;
  directory: string;
  title: string | null;
  parentID: string | null;
  parentRef?: string | null;
  createdAt: number | null;
  updatedAt: number;
  lastPromptAt?: string;
}

interface CachedSession {
  size: number;
  mtimeMs: number;
  session: StoredSession;
}

const sessionCache = new Map<string, Map<string, CachedSession>>();
const activeSessionScans = new Map<string, Promise<StoredSession[]>>();

/**
 * Asynchronous, incremental view of OpenCode's metadata store. A large imported
 * account used to synchronously walk and parse every JSON file on each 150 ms
 * ref poll, freezing all daemon traffic. Directory enumeration and stats now
 * yield, unchanged files stay parsed in the cache, and concurrent ticks share
 * one scan.
 */
async function sessionsFor(configDir: string, worktreePath?: string): Promise<StoredSession[]> {
  return openCodeSessionsFor(configDir, worktreePath);
}

/**
 * Top-level sessions, newest first, optionally only those recorded against
 * `worktreePath`. The recorded directory is compared through `sameNativeCwd`:
 * exact on POSIX, while on Windows OpenCode may record one directory with a
 * different drive-letter case or separators than the daemon's worktree path.
 * Exported, with an injectable platform, for the every-OS discovery cases.
 */
export async function openCodeSessionsFor(
  configDir: string,
  worktreePath?: string,
  platform: NodeJS.Platform = process.platform,
): Promise<StoredSession[]> {
  // `parentID` identifies child/subagent sessions. They are native side
  // threads, never the top-level conversation a Puddle runtime owns.
  const all = (await allSessions(configDir)).filter((session) => session.parentID === null);
  return worktreePath === undefined
    ? all
    : all.filter((session) => sameNativeCwd(session.directory, worktreePath, platform));
}

async function allSessions(configDir: string, includeLastPrompt = false): Promise<StoredSession[]> {
  const key = JSON.stringify([configDir, includeLastPrompt]);
  const active = activeSessionScans.get(key);
  if (active) return active;
  const scan = scanSessions(configDir, includeLastPrompt).finally(() => {
    if (activeSessionScans.get(key) === scan) activeSessionScans.delete(key);
  });
  activeSessionScans.set(key, scan);
  return scan;
}

async function scanSessions(
  configDir: string,
  includeLastPrompt: boolean,
): Promise<StoredSession[]> {
  // Keep the snapshot genuinely behind the create response, not merely behind
  // a promise microtask that would still run before socket I/O gets a turn.
  await new Promise<void>((resolve) => setImmediate(resolve));
  const root = join(dataDir(configDir), 'storage', 'session');
  const cached = sessionCache.get(configDir) ?? new Map<string, CachedSession>();
  sessionCache.set(configDir, cached);
  const found: StoredSession[] =
    (await openCodeDatabaseSessions(configDir, { includeLastPrompt })) ?? [];
  const known = new Set(found.map((session) => session.id));
  const files = await walkJson(root, 3);
  const live = new Set(files);
  for (const file of cached.keys()) if (!live.has(file)) cached.delete(file);
  for (let offset = 0; offset < files.length; offset += METADATA_CONCURRENCY) {
    const batch = files.slice(offset, offset + METADATA_CONCURRENCY);
    const entries = await Promise.all(batch.map((file) => readStoredSession(file, cached)));
    for (const entry of entries) {
      if (entry !== null && !known.has(entry.session.id)) {
        known.add(entry.session.id);
        found.push(entry.session);
      }
    }
  }
  return found.sort((a, b) => b.updatedAt - a.updatedAt);
}

async function readStoredSession(
  file: string,
  cached: Map<string, CachedSession>,
): Promise<CachedSession | null> {
  // `basename`, not a split on `/`: Windows walks yield `\`-separated paths.
  const name = basename(file);
  if (!name.startsWith('ses_') || !name.endsWith('.json')) return null;
  try {
    const stats = await stat(file);
    let entry = cached.get(file);
    if (entry !== undefined && entry.size === stats.size && entry.mtimeMs === stats.mtimeMs) {
      return entry;
    }
    const record = JSON.parse(await readFile(file, 'utf8')) as {
      id?: string;
      directory?: string;
      cwd?: string;
      title?: string;
      parentID?: string;
      time?: { updated?: number; created?: number };
    };
    const dir = record.directory ?? record.cwd;
    if (dir === undefined) return null;
    const createdAt = normaliseEpoch(record.time?.created);
    entry = {
      size: stats.size,
      mtimeMs: stats.mtimeMs,
      session: {
        id: record.id ?? name.slice(0, -'.json'.length),
        directory: dir,
        title: typeof record.title === 'string' ? record.title.trim().slice(0, 80) || null : null,
        parentID: typeof record.parentID === 'string' ? record.parentID : null,
        createdAt,
        updatedAt: normaliseEpoch(record.time?.updated) ?? createdAt ?? 0,
      },
    };
    cached.set(file, entry);
    return entry;
  } catch {
    return null; // unreadable or unexpected shape — skip
  }
}

async function newestSessionId(
  configDir: string,
  worktreePath: string,
  excludeRefs: ReadonlySet<string> = new Set(),
): Promise<string | null> {
  return (
    (await sessionsFor(configDir, worktreePath)).find((session) => !excludeRefs.has(session.id))
      ?.id ?? null
  );
}

function sessionBornFor<T extends { createdAt: number | null }>(
  candidates: T[],
  sessionCreatedAt: string,
): T | undefined {
  const createdAt = Date.parse(sessionCreatedAt);
  if (!Number.isFinite(createdAt)) return undefined;
  const ranked = candidates
    .filter(
      (candidate) =>
        candidate.createdAt !== null &&
        candidate.createdAt >= createdAt - 5_000 &&
        candidate.createdAt <= createdAt + SESSION_START_WINDOW_MS,
    )
    .sort((a, b) => Math.abs(a.createdAt! - createdAt) - Math.abs(b.createdAt! - createdAt));
  const best = ranked[0];
  const second = ranked[1];
  if (
    best !== undefined &&
    second !== undefined &&
    Math.abs(second.createdAt! - createdAt) - Math.abs(best.createdAt! - createdAt) < 15_000
  ) {
    return undefined; // too close to prove ownership safely
  }
  return best;
}

/** OpenCode currently stores epoch milliseconds; tolerate seconds from older builds. */
function normaliseEpoch(value: number | undefined): number | null {
  if (value === undefined || !Number.isFinite(value)) return null;
  return value < 10_000_000_000 ? value * 1000 : value;
}

/** Absolute paths of every .json file under `dir`, to a bounded depth. */
async function walkJson(dir: string, depth: number): Promise<string[]> {
  if (depth < 0) return [];
  const out: string[] = [];
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walkJson(path, depth - 1)));
    else if (entry.name.endsWith('.json')) out.push(path);
  }
  return out;
}

/**
 * `opencode export` JSON → readable text. Only user/assistant text parts are
 * kept; tool invocations collapse to a count, matching the other adapters.
 */
function renderExport(stdout: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return stdout.trim(); // not JSON after all — better than nothing
  }
  const messages = extractMessages(parsed);
  if (messages === null) return '';
  const out: string[] = [];
  let toolCalls = 0;
  const flushTools = () => {
    if (toolCalls > 0) out.push(`_(ran ${toolCalls} tool call${toolCalls === 1 ? '' : 's'})_`);
    toolCalls = 0;
  };
  for (const message of messages) {
    const role = message.role === 'user' ? 'User' : 'Assistant';
    const text: string[] = [];
    for (const part of message.parts ?? []) {
      if (part.type === 'tool' || part.type === 'tool-invocation') toolCalls++;
      else if (typeof part.text === 'string' && part.text.trim() !== '')
        text.push(part.text.trim());
    }
    if (text.length === 0) continue;
    flushTools();
    out.push(`## ${role}\n\n${text.join('\n\n')}`);
  }
  flushTools();
  return out.join('\n\n');
}

interface ExportedMessage {
  role?: string;
  parts?: Array<{ type?: string; text?: string }>;
}

function extractMessages(parsed: unknown): ExportedMessage[] | null {
  if (Array.isArray(parsed)) return parsed as ExportedMessage[];
  if (parsed !== null && typeof parsed === 'object') {
    const messages = (parsed as { messages?: unknown }).messages;
    if (Array.isArray(messages)) return messages as ExportedMessage[];
  }
  return null;
}
