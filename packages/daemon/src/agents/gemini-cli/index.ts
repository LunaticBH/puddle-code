import { prepareGeminiInteractive } from './control.js';
import { prepareGeminiHeadless } from './headless.js';
import { geminiRuntimeAssets } from './runtime-assets.js';
import { geminiHistory, isGeminiChatFile } from './history.js';
import { GEMINI_UNSET_ENV, geminiAccountEnv } from './account-env.js';
import { GEMINI_BUSY, GEMINI_COMPOSER, GEMINI_CONFIRMATION, GEMINI_DIALOGS } from './screen.js';
import {
  GEMINI_LOGIN_FOLDER,
  GEMINI_LOGIN_HINT,
  geminiLoginEvidence,
  geminiLoginScreen,
  geminiSignedIn,
} from './login.js';
import { existsSync, readFileSync } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, win32 } from 'node:path';
import type { AgentAdapter } from '../adapter.js';
import { matchesAgentProcess } from '../process-match.js';
import { sameNativeCwd } from '../native-cwd.js';
import { installGeminiLifecycleHooks } from './hooks.js';
import { lifecycleVersionAtLeast } from '../lifecycle-version.js';

/** gemini-cli hardcodes this directory name under its (overridable) home. */
const GEMINI_DIR = '.gemini';

/**
 * Gemini CLI adapter.
 *
 * Verified against @google/gemini-cli 0.53.1 (2026-07-31) with `--help` and a
 * scratch-install probe, and against 0.73.0 (2026-12-12, K22) by reading its
 * bundle with grep and sed, without running it. What 0.73.0 still needs from a
 * live signed-in run is listed at the end.
 * - **Isolation is `GEMINI_CLI_HOME`, not a config-dir variable.** gemini-cli
 *   hardcodes `.gemini` and resolves its parent through its own `homedir()`,
 *   which checks `GEMINI_CLI_HOME` before `os.homedir()` (0.53.1 probe, same
 *   function in the 0.73.0 bundle). Verified: with it set,
 *   `<dir>/.gemini/{projects.json,history/,tmp/}` appeared there. The widely
 *   cited **`GEMINI_CONFIG_DIR` does NOTHING** — verified: with it set the CLI
 *   still read the real `~/.gemini/settings.json`, which would violate SPEC §2
 *   by writing into a config dir puddle did not create. Do not switch to it.
 * - **Credentials stay in the account (0.73.0 bundle).** With
 *   `GEMINI_FORCE_FILE_STORAGE=true` an API key goes to the account's
 *   encrypted `.gemini/gemini-credentials.json` instead of the one keychain
 *   entry the machine shares, and Google sign-in to `.gemini/oauth_creds.json`.
 *   Inherited keys, Google credential variables and `CI` are removed
 *   (account-env.ts). Gemini's own `.env` lookup walks up from the working
 *   folder and still reads a `.env` or trusted `.gemini/.env` there or above it,
 *   the user's real home included: Puddle neither reads nor blocks those.
 * - `--session-id <uuid>` ("Start a new session with a manually provided UUID")
 *   means ids ARE presettable, so `presetSessionId: true` and
 *   `agent_session_ref === sessions.id`, as for claude-code. In 0.73.0 it
 *   refuses an id any chat file already holds ("already exists").
 * - **`-r/--resume` takes a full UUID in 0.73.0** (bundle: it matches the id
 *   against the chats it lists), but lists only chats with resumable content,
 *   so a chat that was never prompted can neither resume nor start again under
 *   its id, and an id no chat holds cannot resume but starts again.
 *   `unstartedConversation` reports both and the session service starts a
 *   fresh conversation in the same placement (SPEC §5). 0.53.1 documented
 *   only `latest` or an index; whether it took a UUID was never verified.
 * - Chats are `chats/session-<ISO minute>-<first 8 of the id>.jsonl` in 0.73.0,
 *   with a counter before the short id when the name is taken and the full id
 *   in the first record only (history.ts). 0.53.1 wrote `.json`.
 * - `-i/--prompt-interactive <text>` seeds a prompt and stays interactive.
 *   `-p/--prompt` is HEADLESS (prints and exits), so using it for a session
 *   would make every session exit immediately.
 * - Both `-y/--yolo` and `--approval-mode {default,auto_edit,yolo,plan}` exist;
 *   the explicit mode is used as the newer, unambiguous spelling.
 * - **There is no `auth` subcommand** (only mcp/extensions/skills/hooks/gemma),
 *   so there is no `gemini auth login` or `auth status`. Login is the first-run
 *   interactive picker, run in an empty folder inside the account that only the
 *   login trusts (`loginFolder`). The check is presence-only: the files Gemini
 *   writes before Google refuses a personal sign-in prove nothing, so a login
 *   counts only when the screen shows the composer with no auth error
 *   (login.ts), and no credential file is ever opened. Personal Google sign-in
 *   ended for 0.73.0: Google refused the client on 2026-12-12 and points users
 *   to Antigravity. An API key, a Code Assist licence and Vertex AI remain.
 * - Status strings (screen.ts) are 0.73.0's LoadingIndicator, composer and the
 *   trust, auth and API key dialogs drawn in the composer's place.
 * - Projects are keyed in `<home>/.gemini/projects.json` (absolute cwd → short
 *   name) with per-project `history/<name>/` and `tmp/<name>/` dirs. On
 *   Windows the keys are lower-cased (gemini-cli source reading), so they are
 *   matched through sameNativeCwd there; see geminiChatsDir.
 * - On Windows state also lives under `GEMINI_CLI_HOME`, since its homedir()
 *   override is platform-neutral, and hooks get Puddle's one shell string that
 *   cmd.exe, Windows PowerShell and Git Bash run alike (managed-helpers.ts).
 *   0.73.0 was installed on the port machine for one test only (npm, outside
 *   any home): which shell it uses for hooks there is still unverified.
 * - **Hooks need a trusted folder (0.73.0 bundle).** Gemini loads no hooks from
 *   settings in a folder it does not trust, and a headless run there exits, so
 *   trust.ts reads its trust rule first: an untrusted interactive launch runs
 *   with `native_sync: fallback`, and a headless one is refused. Sessions are
 *   never trusted on the user's behalf. Older versions' rule was not read.
 * - Additive SessionStart/SessionEnd hooks carry native identity without
 *   replacing user hooks. Fixtures pin their configuration shape; repeat the
 *   logged-in lifecycle acceptance when upgrading beyond 0.53.1.
 * - **Needs a live signed-in 0.73.0 run** (none has run in Puddle): the status
 *   strings on a real screen, `--resume <uuid>` restoring a prompted chat, the
 *   never-prompted restart, the login screen verdicts after an API key, Code
 *   Assist or Vertex AI sign-in, the lifecycle hooks and headless turns, and
 *   the trust check against a real trust choice (docs/acceptance/phase-7-agents.md).
 *
 * No `conversationShare` and `migratableSessions: false`: chats are per-project
 * files, not per-conversation directories.
 */
export const geminiCli: AgentAdapter = {
  runtimeAssets: geminiRuntimeAssets,
  scriptedTurns: true,
  prepareHeadlessLaunch: prepareGeminiHeadless,
  prepareLifecycleLaunch: prepareGeminiInteractive,
  // Peer agents X7: off until the owner has read Gemini CLI's terms on this use (D11).
  peerAccessDefault: 'off',
  id: 'gemini-cli',
  displayName: 'Gemini CLI',
  binary: 'gemini',
  // 0.53.1 starts dist/index.js. 0.73.0's package `bin` is its one bundle,
  // bundle/gemini.js (read in its package.json, K22).
  matchesProcess: (command) =>
    matchesAgentProcess(command, 'gemini', [
      '@google/gemini-cli/dist/index.js',
      '@google/gemini-cli/bundle/gemini.js',
    ]),
  capabilities: {
    resume: true,
    presetSessionId: true,
    skipPermissions: true,
    migratableSessions: false,
  },

  env: geminiAccountEnv,
  unsetEnv: GEMINI_UNSET_ENV,

  prepareConfigDir(configDir) {
    installGeminiLifecycleHooks(configDir);
  },

  reconcileConfigDir(account) {
    if (existsSync(account.config_dir)) installGeminiLifecycleHooks(account.config_dir);
  },

  launchArgs(opts) {
    return [
      ...(opts.commandArgs ?? []),
      '--session-id',
      // A new id in place of a chat that cannot resume (K22), else the placement's.
      opts.nativeSessionId ?? opts.sessionId,
      ...(opts.skipPermissions ? ['--approval-mode', 'yolo'] : []),
      // --prompt is headless and would exit immediately; -i stays interactive.
      ...(opts.prompt !== undefined ? ['--prompt-interactive', opts.prompt] : []),
    ];
  },

  resumeArgs(ref, opts) {
    return [
      ...(opts.commandArgs ?? []),
      '--resume',
      ref,
      ...(opts.skipPermissions ? ['--approval-mode', 'yolo'] : []),
      ...(opts.prompt !== undefined ? ['--prompt-interactive', opts.prompt] : []),
    ];
  },

  loginArgs() {
    // No auth subcommand: a bare launch shows the first-run auth picker.
    return [];
  },
  loginHint: GEMINI_LOGIN_HINT,
  loginFolder: GEMINI_LOGIN_FOLDER,
  // No status command, and Google writes its files before it accepts the
  // client: presence only, confirmed by the login screen (login.ts).
  loginCheck: 'presence',
  loginEvidence: (account) => geminiLoginEvidence(account.config_dir),
  loginScreen: geminiLoginScreen,
  checkLoggedIn: (account) => geminiSignedIn(account.config_dir),

  async resolveSessionRef(opts) {
    return opts.nativeSessionId ?? opts.sessionId; // preset via --session-id
  },

  /**
   * A chat Gemini cannot resume (K22, read in the 0.73.0 bundle): `--resume`
   * lists only chats with resumable content, and `--session-id` refuses an id
   * whose full value a `session-*-<first 8>` file holds in its first record
   * (SessionSelector.sessionExists). `empty` when every file of the id was
   * read whole and none has content: the id is taken. `absent` when the
   * worktree's project is known and no chat file names the id: `--resume`
   * finds nothing, and `--session-id` takes the id again. Null otherwise.
   */
  async unstartedConversation(ref, worktreePath, account) {
    const project = geminiProjectName(account.config_dir, worktreePath);
    if (project === null) return null;
    const short = `-${ref.slice(0, 8)}.json`;
    let found = false;
    let uncertain = false;
    for (const dir of projectChatDirs(geminiDir(account.config_dir), project)) {
      let names: string[];
      try {
        names = await readdir(dir);
      } catch (error) {
        // A folder Gemini has not made holds no chat; any other failure is not certain.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        return null;
      }
      for (const name of names) {
        if (!isGeminiChatFile(name) || !(name.endsWith(short) || name.endsWith(`${short}l`)))
          continue;
        try {
          const path = join(dir, name);
          const stats = await stat(path);
          if (!stats.isFile()) {
            uncertain = true;
            continue;
          }
          const chat = await geminiHistory(path, name, stats);
          // A first record Puddle cannot read might still name the id for Gemini.
          if (chat.id === null) uncertain = true;
          if (chat.id !== ref) continue;
          if (!chat.empty || chat.subagent) return null;
          found = true;
        } catch {
          return null; // vanished or unreadable: not certain
        }
      }
    }
    if (found) return 'empty';
    return uncertain ? null : 'absent';
  },

  conversationDiscovery: {
    watchRoots: (account) => [geminiDir(account.config_dir)],
    discover: (account) => discoverGeminiConversations(account.config_dir),
  },
  lifecycleSignals: true,
  checkLifecycleSupport: () => lifecycleVersionAtLeast('gemini', ['--version'], [0, 53, 1]),

  /**
   * The newest chat in the worktree's project that Gemini could resume, by the
   * full id in its first record: a 0.73.0 file name holds only the id's first 8
   * characters. Refs another session owns are skipped.
   */
  async discoverSessionRef(worktreePath, account, context) {
    const dir = chatsDir(account.config_dir, worktreePath);
    if (dir === null) return null;
    let best: { id: string; mtimeMs: number } | null = null;
    for (const name of await safeReaddir(dir)) {
      if (!isGeminiChatFile(name)) continue;
      try {
        const path = join(dir, name);
        const stats = await stat(path);
        if (!stats.isFile()) continue;
        const chat = await geminiHistory(path, name, stats);
        if (chat.id === null || chat.empty || chat.subagent) continue;
        if (context?.excludeRefs?.has(chat.id)) continue;
        if (best === null || stats.mtimeMs > best.mtimeMs)
          best = { id: chat.id, mtimeMs: stats.mtimeMs };
      } catch {
        /* vanished between readdir and stat */
      }
    }
    return best?.id ?? null;
  },

  /**
   * Gemini CLI 0.73.0's own strings, read in its bundle (interactiveCli, the
   * LoadingIndicator and the composer), not yet seen in a signed-in PTY. The
   * busy marker `(esc to cancel, 4s)` (`1m 5s` past a minute) is drawn only
   * while the model responds. A confirmation shows "Waiting for user
   * confirmation..." without it, and needs the user, so it is waiting, as is
   * a trust, auth or API key dialog drawn in the composer's place. The
   * composer, with its placeholder, stays drawn while Gemini responds, so the
   * rendered screen decides busy first. The stream patterns serve owners with
   * no screen: the busy text is never a waiting match.
   */
  statusPatterns: {
    screen: {
      waitingInput: [GEMINI_CONFIRMATION, ...GEMINI_DIALOGS, ...GEMINI_COMPOSER],
      busy: [GEMINI_BUSY],
    },
    waitingInput: [GEMINI_CONFIRMATION, ...GEMINI_DIALOGS, ...GEMINI_COMPOSER],
    busy: [GEMINI_BUSY],
  },
};

function geminiDir(configDir: string): string {
  return join(configDir, GEMINI_DIR);
}

/**
 * The chats directory for `worktreePath`, resolved through the CLI's own
 * `projects.json` map (absolute cwd → short project name) rather than by
 * recomputing its hashing. Null when the project has not been seen yet.
 */
function chatsDir(configDir: string, worktreePath: string): string | null {
  return geminiChatsDir(configDir, worktreePath);
}

/**
 * `chatsDir` with an injectable platform, exported for the every-OS cases.
 * An exact key wins. On Windows Gemini CLI lower-cases its projects.json keys
 * (ProjectRegistry.normalizePath, read in gemini-cli's source; not run live,
 * as no Gemini CLI is installed on the port machine), so a key naming the
 * same directory through `sameNativeCwd` is accepted there. POSIX stays exact.
 */
export function geminiChatsDir(
  configDir: string,
  worktreePath: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const name = geminiProjectName(configDir, worktreePath, platform);
  if (name === null) return null;
  for (const candidate of projectChatDirs(geminiDir(configDir), name)) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * The worktree's project name in the account's `projects.json`, or null when
 * the file cannot be read or names no single project for the worktree.
 */
function geminiProjectName(
  configDir: string,
  worktreePath: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  try {
    const raw = readFileSync(join(geminiDir(configDir), 'projects.json'), 'utf8');
    const map = (JSON.parse(raw) as { projects?: Record<string, string> }).projects ?? {};
    const name =
      map[worktreePath] ??
      (platform === 'win32' ? windowsProjectName(map, worktreePath) : undefined);
    return typeof name === 'string' ? name : null;
  } catch {
    return null;
  }
}

/** Where a project's chats may be. Observed layout is tmp/<name>/; chats/ is the documented subdirectory. */
function projectChatDirs(root: string, name: string): string[] {
  return [
    join(root, 'tmp', name, 'chats'),
    join(root, 'history', name, 'chats'),
    join(root, 'tmp', name),
  ];
}

/**
 * The Windows fallback for `geminiChatsDir`. Several keys can name one
 * directory (an older CLI kept the original spelling, a newer one the
 * lower-cased form). Keys that agree on a project name are not ambiguous;
 * when they differ, only the lower-cased normalised form Gemini writes on
 * Windows is taken, and otherwise discovery refuses rather than reading
 * whichever stale project happens to come first in the file.
 */
function windowsProjectName(map: Record<string, string>, worktreePath: string): string | undefined {
  const matches = Object.entries(map).filter(([cwd]) => sameNativeCwd(cwd, worktreePath, 'win32'));
  const names = new Set(matches.map(([, name]) => name));
  if (names.size <= 1) return matches[0]?.[1];
  const normalised = win32.normalize(worktreePath);
  const lowered = (
    normalised.length > 3 ? normalised.replace(/\\+$/, '') : normalised
  ).toLowerCase();
  return matches.find(([cwd]) => cwd === lowered)?.[1];
}

async function safeReaddir(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
}

/** Metadata and bounded startup evidence; unchanged chat files reuse cached inspection. */
async function discoverGeminiConversations(
  configDir: string,
): Promise<import('../adapter.js').NativeConversation[]> {
  await new Promise<void>((resolve) => setImmediate(resolve));
  const root = geminiDir(configDir);
  let projects: Record<string, string>;
  try {
    const raw = JSON.parse(await readFile(join(root, 'projects.json'), 'utf8')) as {
      projects?: Record<string, string>;
    };
    projects = raw.projects ?? {};
  } catch {
    return [];
  }
  const result: import('../adapter.js').NativeConversation[] = [];
  const seen = new Set<string>();
  for (const [cwd, name] of Object.entries(projects)) {
    for (const dir of projectChatDirs(root, name)) {
      let names: string[];
      try {
        names = await readdir(dir);
      } catch {
        continue;
      }
      for (const filename of names) {
        if (!isGeminiChatFile(filename)) continue;
        try {
          const path = join(dir, filename);
          const stats = await stat(path);
          if (!stats.isFile()) continue;
          const { ref, empty, subagent, lastPromptAt } = await geminiHistory(
            path,
            filename.replace(/\.jsonl?$/, ''),
            stats,
          );
          if (empty || subagent || seen.has(ref)) continue;
          seen.add(ref);
          result.push({
            ref,
            cwd,
            title: null,
            parentRef: null,
            createdAt: stats.birthtime.toISOString(),
            updatedAt: stats.mtime.toISOString(),
            lastPromptAt,
          });
        } catch {
          /* vanished during the scan */
        }
      }
    }
  }
  return result.sort((a, b) => Date.parse(b.updatedAt ?? '') - Date.parse(a.updatedAt ?? ''));
}
