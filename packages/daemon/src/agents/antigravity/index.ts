import { existsSync } from 'node:fs';
import type { AgentAdapter } from '../adapter.js';
import { matchesAgentProcess } from '../process-match.js';
import {
  ANTIGRAVITY_UNSET_ENV,
  antigravityAccountEnv,
  ensureAntigravityHome,
} from './account-env.js';
import {
  antigravityHasConversation,
  antigravityRefMatches,
  antigravityResumeCandidates,
  antigravitySnapshot,
  resolveAntigravityRef,
} from './conversations.js';
import {
  ANTIGRAVITY_LAUNCH_OPTIONS,
  antigravityLaunchArgs,
  prepareAntigravityLaunch,
} from './launch.js';
import { ANTIGRAVITY_LOGIN_FOLDER, ANTIGRAVITY_LOGIN_HINT, antigravitySignedIn } from './login.js';

/** Shown before an Antigravity account is named, and as the refusal of a second one. */
export const ANTIGRAVITY_SINGLE_ACCOUNT_NOTE =
  'Antigravity keeps one sign-in for this computer user, shared with the Antigravity app. Puddle can use only that one.';

/**
 * Antigravity CLI (`agy`) adapter (K23).
 *
 * Verified against 1.5.30 on Windows, 2026-12-13. What was run, each time with
 * USERPROFILE, HOME, APPDATA, LOCALAPPDATA, TEMP and TMP pointing at a fresh
 * empty folder, auto-update off and nothing signed in: `--version` (prints the
 * bare version), `--help`, `login --help` and `login --status` (exit 1, "not
 * signed in"). Earlier hands-on runs that day also listed conversations, MCP
 * servers and plugins, and started the backend once, which logged where its
 * conversations live. What was only read: Google's docs and changelog, the
 * docs bundled in the binary and the binary's strings. No signed-in session
 * has run, and no screen text of the agent has been seen.
 *
 * - **Isolation** (account-env.ts): each account gets a home folder of its own,
 *   `<config dir>/home`. Windows moves USERPROFILE there (state follows it
 *   alone, observed) and keeps HOME for Git. POSIX moves HOME and names the
 *   owner's global git config by path. The real `~/.gemini` and `~/.agents`
 *   are never read or written. Auto-update is off, and inherited Google keys,
 *   Antigravity's own session variables and Claude's are taken out. The
 *   agent's own tools see the moved home too: one that finds its state there
 *   (rustup, Go's module cache or npm's user config on POSIX, or on Windows
 *   a tool that reads USERPROFILE) starts empty inside the agent. An
 *   inherited XDG_* variable on POSIX is passed through unchanged.
 *   Antigravity was not seen to read one.
 * - **One sign-in per computer user** (`singleAccountPerHost`): the sign-in
 *   lives in the OS credential store, shared with the Antigravity app and IDE
 *   whatever the home folder says (research, not seen live). So Puddle holds
 *   at most one Antigravity account on a host, across every profile, and never
 *   offers it as a switch or migration target. The binary falls back to a file
 *   when the keyring fails; whether that file follows the home is unknown, so
 *   the rule holds everywhere until a live run shows otherwise.
 * - **Login** (login.ts): `agy login --no-browser` in an empty folder inside
 *   the account; the owner opens the address and pastes the code himself.
 *   `agy login --status` decides signed in (exit 0) or not (exit 1), after
 *   checking agy is 1.5.28 or newer. Nothing on disk shows a sign-in, so the
 *   login watch asks again after login output. Puddle never runs `agy logout`.
 * - **Launch** (launch.ts): `--model`, `--effort`, the skip-permissions gate's
 *   `--dangerously-skip-permissions`, `-i <prompt>` and `--conversation <id>`.
 *   `--mode` (accept-edits, auto, plan) equals nothing Puddle stores and is not
 *   passed. Each launch refuses an agy older than 1.5.28 with a launch error
 *   naming its version, or saying the version could not be read (K23 review).
 * - **Conversations** (conversations.ts): Antigravity mints its own ids. Puddle
 *   snapshots them before a launch and adopts only one that appeared since and
 *   that Antigravity's workspace cache names for this worktree. The folders
 *   come from the docs (`antigravity-cli/conversations/<id>.db`,
 *   `antigravity-cli/brain/<id>/`) and the 1.5.30 log
 *   (`antigravity/conversations`); all three are read. Two new ids, as a
 *   subagent or a second launch in the same worktree leaves, block adoption.
 * - **Status**: no patterns, since no screen text has been seen, and no
 *   lifecycle hooks yet, so sessions run with `native_sync: fallback` and show
 *   running while output flows (K24 adds hooks and headless turns).
 * - **Not offered**: the chat view, puddlang control and headless mode
 *   (`scriptedTurns` absent), usage reading, shared profile config, account
 *   import, account switching and session migration. Each is absent here, so
 *   the core refuses it as it does for any agent without the hook.
 *
 * Process names: the release archives install `agy` (macOS and Linux tarballs
 * hold `antigravity`), and Windows downloads are `cli_windows_x64.exe` and
 * `cli_windows_arm64.exe` (Google's manifests, read on 2026-12-13).
 */
export const antigravity: AgentAdapter = {
  id: 'antigravity',
  displayName: 'Antigravity',
  binary: 'agy',
  matchesProcess: (command) =>
    ['agy', 'antigravity', 'cli_windows_x64', 'cli_windows_arm64'].some((binary) =>
      matchesAgentProcess(command, binary, []),
    ),
  capabilities: {
    resume: true,
    presetSessionId: false,
    skipPermissions: true,
    migratableSessions: false,
  },
  singleAccountPerHost: { note: ANTIGRAVITY_SINGLE_ACCOUNT_NOTE },
  runtimeProviderListed: true,

  env: (account) => antigravityAccountEnv(account),
  unsetEnv: ANTIGRAVITY_UNSET_ENV,

  prepareConfigDir(configDir) {
    ensureAntigravityHome(configDir);
  },

  reconcileConfigDir(account) {
    if (existsSync(account.config_dir)) ensureAntigravityHome(account.config_dir);
  },

  launchOptions: ANTIGRAVITY_LAUNCH_OPTIONS,
  launchArgs: antigravityLaunchArgs,
  resumeArgs(ref, opts) {
    return ['--conversation', ref, ...antigravityLaunchArgs(opts)];
  },
  prepareLifecycleLaunch: prepareAntigravityLaunch,

  loginArgs() {
    return ['login', '--no-browser'];
  },
  loginHint: ANTIGRAVITY_LOGIN_HINT,
  loginFolder: ANTIGRAVITY_LOGIN_FOLDER,
  checkLoggedIn: (account) => antigravitySignedIn(account.config_dir),
  // `agy login --status` reads the OS credential store, which may prompt on a
  // Linux or macOS desktop (unverified), so no unattended check asks it there.
  loginCheckKeyring: true,

  async existingSessionRefs(_worktreePath, account) {
    return antigravitySnapshot(account.config_dir);
  },

  async resumeCandidates(worktreePath, account) {
    return antigravityResumeCandidates(account.config_dir, worktreePath);
  },

  // No lifecycle channel names the conversation until K24's hooks, so the
  // core captures it from this snapshot while the session runs (K23 review).
  refsBySnapshot: true,

  async resolveSessionRef(opts, account, excludeRefs = new Set()) {
    // The placement id means "not visible yet": resume recovers the real ref
    // through discoverSessionRef with the launch's snapshot.
    return (
      (await resolveAntigravityRef(account.config_dir, opts.worktreePath, excludeRefs)) ??
      opts.sessionId
    );
  },

  async discoverSessionRef(worktreePath, account, context) {
    // Without the launch's snapshot there is no telling a new conversation
    // from an old one, and the newest in a folder is never adopted.
    if (context?.priorRefs === undefined) return null;
    const known = new Set([...context.priorRefs, ...(context.excludeRefs ?? [])]);
    return resolveAntigravityRef(account.config_dir, worktreePath, known, { deadlineMs: 0 });
  },

  sessionRefMatches(ref, context, account) {
    return antigravityRefMatches(account.config_dir, ref, context.worktreePath);
  },

  hasConversation(ref, account) {
    return antigravityHasConversation(account.config_dir, ref);
  },

  statusPatterns: { waitingInput: [] },
};
