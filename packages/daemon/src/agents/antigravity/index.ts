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
import { prepareAntigravityHeadless } from './headless.js';
import { ANTIGRAVITY_SIGNAL_SOURCE, installAntigravityHooks } from './hooks.js';
import {
  ANTIGRAVITY_LAUNCH_OPTIONS,
  antigravityCommandFlagIssue,
  antigravityLaunchArgs,
  antigravityWithoutLaunchOptionArgs,
  prepareAntigravityLaunch,
} from './launch.js';
import { ANTIGRAVITY_LOGIN_FOLDER, ANTIGRAVITY_LOGIN_HINT, antigravitySignedIn } from './login.js';

/** Shown before an Antigravity account is named, and as the refusal of a second one. */
export const ANTIGRAVITY_SINGLE_ACCOUNT_NOTE =
  'Antigravity keeps one sign-in for this computer user, shared with the Antigravity app. Puddle can use only that one.';

/**
 * Antigravity CLI (`agy`) adapter (K23, K24).
 *
 * Verified against 1.5.30 on Windows, 2026-12-13. What was run, each time with
 * USERPROFILE, HOME, APPDATA, LOCALAPPDATA, TEMP and TMP pointing at a fresh
 * empty folder, auto-update off and nothing signed in: `--version` (prints the
 * bare version), `--help`, `login --help` and `login --status` (exit 1, "not
 * signed in"). Earlier hands-on runs that day also listed conversations, MCP
 * servers and plugins, and started the backend once, which logged where its
 * conversations live. What was only read: Google's docs and changelog, the
 * docs bundled in the binary and the binary's strings. K24 ran `--help`
 * again the same way and read the bundled `hooks.md`.
 *
 * One signed-in interactive session ran live on 2026-12-14, on 1.5.30 on
 * Windows, in a throwaway Puddle home with one account
 * (`docs/acceptance/integration.md`, "Real accounts after K25"). Seen there:
 * the sign-in through `agy login --no-browser`, Puddle's hooks read from the
 * moved home, the conversation bound at launch, Kill, and Resume with
 * `--conversation`. Not run live yet: a headless turn, a second account on
 * the host, a limit, a clear and a subagent.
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
 *   the account; the owner opens the address and pastes the code (seen live).
 *   `agy login --status` decides signed in (exit 0) or not (exit 1), after
 *   checking agy is 1.5.28 or newer. Nothing on disk shows a sign-in, so the
 *   login watch asks again after login output. Puddle never runs `agy logout`.
 * - **Launch** (launch.ts): `--model`, `--effort`, the skip-permissions gate's
 *   `--dangerously-skip-permissions`, `-i <prompt>` and `--conversation <id>`.
 *   `--mode` (accept-edits, auto, plan) equals nothing Puddle stores and is not
 *   passed. Seen live: Antigravity then runs in its own `auto` mode, which
 *   approves edits and safe commands by itself, so skip-permissions off does
 *   not mean it asks before every command. The owner decided on 2026-12-15 to
 *   leave Antigravity in its own mode, so do not add a `--mode` mapping
 *   without asking. Each launch refuses an agy older than 1.5.28 with a launch
 *   error naming its version, or saying the version could not be read (K23
 *   review).
 * - **Conversations** (conversations.ts): Antigravity mints its own ids. Puddle
 *   snapshots them before a launch and adopts only one that appeared since and
 *   that Antigravity's workspace cache names for this worktree. The folders
 *   come from the docs (`antigravity-cli/conversations/<id>.db`,
 *   `antigravity-cli/brain/<id>/`) and the 1.5.30 log
 *   (`antigravity/conversations`); all three are read. Two new ids, as a
 *   subagent or a second launch in the same worktree leaves, block adoption.
 * - **Hooks** (hooks.ts, K24): Puddle's own hook in the account's
 *   `<config dir>/home/.gemini/config/hooks.json`. `SessionStart` binds the
 *   exact conversation, `PreInvocation` means working and `Stop` means
 *   waiting for input. Each runtime runs its pinned copy of the helper, which
 *   keeps the runtime's conversation in its private hook-state folder, so
 *   another top-level conversation of the same agy drives nothing and
 *   rebinds only while no turn runs (K24 review). On Windows Antigravity's
 *   own dispatcher runs it in one Node (K24 review). Read in the docs: the
 *   file's place and shape, the event names, the payload fields, `cmd /c` on
 *   Windows and failing open. Seen live on 1.5.30: agy reads this file in the
 *   moved home, `SessionStart` fires at launch, before the first-run screens
 *   are answered, and `Stop` ends a turn, also after a resume with
 *   `--conversation`. Needs a live run: that `SessionStart` fires with the new
 *   id after a clear, and that a subagent's events carry `rootConversationId`.
 * - **Native sync** (launch.ts, K24): `full` only when agy is 1.5.30 or newer
 *   and Puddle's hook is in place and on. Anything less runs with
 *   `native_sync: fallback`, and the conversation is captured from snapshots.
 *   The hook reports only for a launch that verified it (K24 review), so the
 *   capture is then the one writer. Under `full` the capture waits out the
 *   launch window and stands in only while no hook has named the
 *   conversation (K24 review).
 * - **Status**: no screen patterns. With the hooks the status follows them.
 *   Without them it shows running while output flows. Seen live: the status
 *   says running while agy waits at its first-run screens (colour scheme,
 *   terms), and again after a resume until the first turn ends, because no
 *   hook fires for a wait that no turn began. Not fixed.
 * - **Title**: agy sets no terminal title and Puddle reads none from its
 *   store, so a session shows its id until the owner names it (seen live).
 * - **Headless** (headless.ts, K24): `agy -p <prompt> --output-format
 *   stream-json`, resuming with `--conversation`, from 1.5.30. Read in the
 *   docs: the flags, the `init`, `step_update` and `result` events, the
 *   statuses and the exit codes. Needs a live run: everything, since no
 *   headless turn has run signed in. Only a programme asks a headless
 *   session, and puddlang control is not offered, so the core still refuses
 *   to open one.
 * - **Not offered**: the chat view, puddlang control (`scriptedTurns` absent:
 *   K24 keeps the refusal, since no interactive ask can yet be matched to its
 *   reply through the hooks, and no headless turn has run), usage reading,
 *   shared profile config, account import, account switching and session
 *   migration. Each is absent here, so the core refuses it as it does for any
 *   agent without the hook.
 *
 * Process names: the release archives install `agy` (macOS and Linux tarballs
 * hold `antigravity`), and Windows downloads are `cli_windows_x64.exe` and
 * `cli_windows_arm64.exe` (Google's manifests, read on 2026-12-13).
 */
export const antigravity: AgentAdapter = {
  // Peer agents X7: off until the owner has read Antigravity's terms on this use (D11).
  peerAccessDefault: 'off',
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
    installAntigravityHooks(configDir);
  },

  reconcileConfigDir(account) {
    if (!existsSync(account.config_dir)) return;
    ensureAntigravityHome(account.config_dir);
    installAntigravityHooks(account.config_dir);
  },

  // Each runtime runs its own pinned copy of the hook helper (K24).
  runtimeAssets: () => ({ 'puddle-signal.mjs': ANTIGRAVITY_SIGNAL_SOURCE }),

  launchOptions: ANTIGRAVITY_LAUNCH_OPTIONS,
  withoutLaunchOptionArgs: antigravityWithoutLaunchOptionArgs,
  commandFlagIssue: antigravityCommandFlagIssue,
  launchArgs: antigravityLaunchArgs,
  resumeArgs(ref, opts) {
    const { commandArgs, ...rest } = opts;
    return [...(commandArgs ?? []), '--conversation', ref, ...antigravityLaunchArgs(rest)];
  },
  prepareLifecycleLaunch: prepareAntigravityLaunch,
  prepareHeadlessLaunch: prepareAntigravityHeadless,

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

  // Without the hooks (native_sync: fallback) the core captures the
  // conversation from this snapshot while the session runs (K23 review).
  // With them, SessionStart names it and the capture stands aside (K24).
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
