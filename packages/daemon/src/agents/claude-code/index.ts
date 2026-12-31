import { observeClaudeJobs } from './jobs/store.js';
import { claudeJobRuntimeProtocol } from './jobs/launch.js';
import { prepareClaudeInteractive, refreshClaudeTurnHooks } from './control.js';
import { CLAUDE_COMPOSER_RULES } from './composer-screen.js';
import { CLAUDE_TURN_FAILURE_REASONS } from './turn-errors.js';
import { prepareClaudeHeadless } from './headless.js';
import { claudeRuntimeAssets } from './runtime-assets.js';
import { CLAUDE_AGENT_VIEW_OFF, claudeAccountEnv } from './agent-view.js';
import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { cp, open, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { agentEnv, execAgent } from '../agent-process.js';
import type { AgentAdapter } from '../adapter.js';
import { withAccountProbe } from '../accounts/probes.js';
import {
  discoverClaudeRef,
  transcriptFiles,
  transcriptHead,
  transcriptRef,
} from './transcript-files.js';
import { claudeUsage } from './usage.js';
import { claudeConversationShare } from './share.js';
import { carryClaudeAccountState } from './carry.js';
import { claudeFolderTrust } from './folder-trust.js';
import { claudeSharedConfig } from './shared-config.js';
import { reconcileClaudeHistorySkill } from './history-skill.js';
import { reconcileClaudePeerSkill } from './peer-skill.js';
import { installStatusHooks } from './hooks.js';
import { launchSettingsArgs } from './launch-settings.js';
import { claudeMcpServerCommands } from './mcp-commands.js';
import { isClaudeShellWrapper } from './shell-wrapper.js';
import { CLAUDE_CONNECTORS_URL, listClaudeConnectors } from './connectors.js';
import { applyClaudeRetentionFloor, readClaudeRetention } from './retention.js';
import { materialiseSettingsLink } from './settings-link.js';
import { installStatusLine, readLiveRateLimits, readLiveUsage } from './statusline.js';
import { claudeUsageScopes } from './usage-scopes.js';
import {
  clearSubscriptionUsage,
  fetchSubscriptionUsage,
  readSubscriptionUsage,
  scrubbedEnv,
} from './usage-cli.js';
import { lifecycleVersionAtLeast } from '../lifecycle-version.js';
import { matchesAgentProcess } from '../process-match.js';
import { lastJsonlOutput, lastJsonlValue, transcriptTimestamp } from '../notification-output.js';
import { claudeChatTranscript } from './transcript/hooks.js';
import { claudePromptAnswer } from './prompt-dialog.js';
import { claudeArtifactChatPrompt } from './artifacts.js';
import { claudeChatProjectSeed } from './chat-project.js';
import { claudeContinueSeed } from './continue.js';
import { claudeMemoryPlaces } from './memory.js';
import {
  CLAUDE_LAUNCH_OPTIONS,
  claudeLaunchOptionArgs,
  claudeWithoutLaunchOptionArgs,
} from './launch-options.js';
import {
  cachedTranscriptPath,
  locateClaudeTranscript,
  rememberTranscriptPath,
} from './transcript/locate.js';
import { claudeContentText } from './transcript/records.js';

/**
 * Claude Code adapter.
 *
 * Flags verified against Claude Code 2.1.208 (2026-07-14):
 * - `--session-id <uuid>` accepted at launch ("must be a valid UUID") → we
 *   preset it to the puddle session id, so agent_session_ref === sessions.id.
 * - `--resume <uuid>` restores a conversation; a positional prompt after it
 *   is submitted on resume (used for the interrupted-restart note, and for
 *   the continue prompt a migration may carry, which is not yet rechecked on
 *   2.1.303). A ref
 *   with no conversation file fails with "No conversation found" (exit 1).
 * - `--dangerously-skip-permissions` bypasses permission prompts, but ONLY once
 *   the config dir records `bypassPermissionsModeAccepted: true` in .claude.json.
 *   Without it, 2.1.x silently downgrades the flag to default ("Permission mode
 *   downgraded to default — bypass requires accepting the disclaimer
 *   interactively first"), so a non-interactive PTY session keeps its prompts.
 *   The disclaimer is otherwise an interactive dialog; puddle writes the flag
 *   only when the user opens the profile skip gate — see acceptSkipPermissions
 *   (verified against Claude Code 2.1.210).
 * - Login runs the bare TUI (see loginArgs); `auth status` verifies it.
 *   `claude auth login` was used through v0.0.28 but has no method picker
 *   (verified 2.1.223): it goes straight to subscription OAuth, with Console
 *   (API billing) and SSO only reachable via --console/--sso flags — the
 *   TUI's "Select login method" screen is the one place the user can choose.
 *   Signing in (either route) writes `oauthAccount` into
 *   `<config_dir>/.claude.json` but does NOT set `hasCompletedOnboarding` —
 *   only the TUI's first-run wizard does. An unset flag makes the first
 *   session run that wizard (theme → sign-in AGAIN → trust), and the wizard
 *   DISCARDS a preset `--session-id`, which also breaks resume. Hence
 *   prepareConfigDir seeds the flag at account creation, before anything
 *   else runs.
 * - macOS keychain OAuth entries are bound to the config-dir PATH: renaming
 *   or copying the dir silently logs the account out while .claude.json still
 *   carries oauthAccount (verified 2.1.208 — migration 004's dir rename did
 *   exactly this). Hence checkLoggedIn asks `auth status` instead of trusting
 *   any stored flag. The login screen, like the wizard, DISCARDS a preset
 *   --session-id — discoverSessionRef recovers the conversation by the cwd
 *   recorded in its JSONL.
 * - `claude -p /usage` prints the subscription rate-limit windows as plain
 *   text (verified 2.1.209) — see claude-usage-cli.ts, including the
 *   API-key-suppresses-the-windows gotcha.
 * - Additive SessionStart/SessionEnd hooks carry session_id, cwd, source, and
 *   fork parent where present (payload names verified against 2.1.238). They
 *   coexist with Puddle's status hooks and any user hooks.
 * - `cleanupPeriodDays` in the config dir's settings.json accepts any whole
 *   number from 1 upwards (3650 through 99999999999 load, 0, -1 and strings
 *   are refused), and ONE refused key drops the whole file, hooks included
 *   (verified against 2.1.303, native Windows build). applyTranscriptRetention
 *   raises it to the profile's floor, validated by settings-rules.ts first,
 *   because the shared conversation store makes any account's sweep delete
 *   everyone's transcripts.
 * - `CLAUDE_CONFIG_DIR` relocates all state: conversation JSONL lands at
 *   `<config_dir>/projects/<escaped-realpath-cwd>/<uuid>.jsonl`. 2.1.303
 *   names that dir after the folder the session runs in, a linked worktree
 *   or a subfolder included, and keeps auto memory under the main repository
 *   root's name (check 7 in docs/acceptance/account-switching.md, a run with
 *   no login). 2.1.208 was recorded naming a worktree's dir after the main
 *   root. Conversation lookup scans every project dir rather than computing
 *   the escaped name, so it holds under either rule.
 * - `--settings <file>` adds a settings file for one launch. While shared
 *   config is on, launch and resume pass `<config_dir>/puddle-launch/
 *   <session-id>.json` with a per-repository `autoMemoryDirectory` (see
 *   launch-settings.ts). Docs only (checked 2026-12-05): that the flag merges
 *   with settings.json rather than replacing it, and that it honours
 *   `autoMemoryDirectory`, are not yet run on the binary.
 * - A session's task list is `<config_dir>/tasks/<session id>/`, per account,
 *   and `todos/` is no longer written. Read from the strings of the 2.1.303
 *   binary, not run (see carry.ts). A migration copies the list into the
 *   target account (carryAccountState).
 * - `--model` and `--effort` carry the session's stored choice on launch,
 *   resume and every headless turn (launch-options.ts). Documentation only:
 *   that they write nothing to the account is unconfirmed (fact R26), the
 *   catalogue is unconfirmed (fact R27), and a model the plan lacks is
 *   unconfirmed (fact R30).
 * - Claude Code asks "Is this a project you created or one you trust?" once
 *   per folder and account (seen on 2.1.303, Windows, 2026-12-11, after a
 *   switch to an account new to the folder). A switch carries the answer
 *   (folder-trust.ts). Where 2.1.303 records it in `.claude.json` is assumed
 *   from public knowledge, not read from a real file.
 *
 * COPY-ON-SELECT, and why puddle cannot suppress it (investigated 2026-08-05,
 * against 2.1.222). Dragging a selection in the TUI copies it, and its
 * `setClipboard` writes the clipboard TWICE: `OSC 52 ; c ; …` for the terminal,
 * AND — whenever it does not believe it is remote — the host clipboard directly
 * (`pbcopy` on macOS, `wl-copy`/`xclip`/`xsel` on Linux). The web terminal holds
 * the OSC 52 payload back until the copy chord (`Terminal.tsx`, SPEC §7), but a
 * spawned process writing the host pasteboard is out of the browser's reach
 * entirely — so with a LOCAL daemon, highlighting still lands on the user's
 * clipboard, from the daemon's side of the wire. (With a remote daemon it writes
 * that host's clipboard, where nobody sees it.)
 *
 * Its own switches are the fix: `copyOnSelect` (default ON) under /config →
 * Input & controls, which the TUI itself hints at ("disable auto-copy in
 * /config"). The native half is gated on `SSH_CONNECTION` (or an attacher
 * capability), so exporting that into the PTY would also route it through OSC 52
 * — deliberately NOT done: it fabricates environment state every tool in the
 * session reads, to fix one agent's setting.
 */

/**
 * Usage-limit texts. Checked 2026-12-05 by reading the strings inside the
 * Claude Code 2.1.303 binary, not on a real limit screen (that needs a signed-in
 * account at its limit). The TUI shows `Usage limit reached` with a suffix
 * (` · wrapping up`, ` · limit resets …`, ` again · continuing automatically …`),
 * composes `You've hit your <name>` from the window names `session limit`,
 * `weekly limit`, `Opus limit` and `Sonnet limit`, and shows
 * `You're out of extra usage`. The spend, fast-mode and context limits are left
 * out: another account does not help with those.
 *
 * Seen on a real account on 2026-12-12 (2.1.303, K19): a new session that ran
 * the default Fable model was refused with "You've reached your Fable limit.
 * /model to switch models." while the account's session window was 26% used.
 * The same wording is assumed for the other model families. It names the model
 * the limit is for, which `usage-scopes.ts` reads (`limitFamily`).
 *
 * The `StopFailure` hook payload carries `error`, one of a fixed set that
 * includes `rate_limit`, and an optional `error_details` message. The turn hook
 * forwards `error_details || error` (`control.ts`), so `limitFailure` matches
 * `rate_limit` and the texts above. 2.1.303 also reports a transient 429 as
 * `rate_limit`, which this cannot tell apart from a usage limit.
 */
const CLAUDE_LIMIT_TEXT = [
  /usage limit reached/i,
  /out of extra usage/i,
  /you['’]ve (?:hit|reached) your (?:session|weekly|fable|opus|sonnet|haiku) limit/i,
];

export const claudeCode: AgentAdapter = {
  runtimeAssets: claudeRuntimeAssets,
  scriptedTurns: true,
  prepareHeadlessLaunch: prepareClaudeHeadless,
  prepareLifecycleLaunch: prepareClaudeInteractive,
  // Peer agents X43 (D32, XF25): the composer the interactive control checks
  // the paste and Enter of an exact ask against, as Claude Code 2.1.303 drew it
  // on Windows in real run 2: two rules, the prompt line between them, a status
  // row and the mode line below. A paste showed in full with the ask's marker
  // last, or as one `[Pasted text #<n> +<k> lines]` line with <k> its line
  // feeds. The footer and the start-up dialogues stay provisional until XF28.
  composerScreen: CLAUDE_COMPOSER_RULES,
  // Peer agents X47 (D37): in print mode Claude denies a tool that would ask,
  // and the headless driver ends that turn with its own text, which a peer ask
  // reports as permission_needed.
  turnFailureReasons: CLAUDE_TURN_FAILURE_REASONS,
  id: 'claude-code',
  displayName: 'Claude Code',
  binary: 'claude',
  matchesProcess: (command) =>
    matchesAgentProcess(command, 'claude', ['@anthropic-ai/claude-code/cli.js']),
  capabilities: {
    resume: true,
    presetSessionId: true,
    skipPermissions: true,
    migratableSessions: true,
  },

  env(account) {
    // Agent view off in every launch and resume (peer agents X53, agent-view.ts).
    return claudeAccountEnv(account.config_dir);
  },

  // After a first artifact publish Claude Code opens the new page in the
  // browser, unless `CLAUDE_CODE_ARTIFACT_AUTO_OPEN=0` (its artifacts
  // documentation, read 2026-12-13). A scheduled run must never open a page on
  // the host's desktop (artifacts and schedules A7, D13). Not yet seen on a
  // binary: manual step M4 confirms it.
  unattendedEnv() {
    return { CLAUDE_CODE_ARTIFACT_AUTO_OPEN: '0' };
  },

  prepareConfigDir(configDir) {
    // The dir is puddle-created and empty at this point; auth login and the
    // TUI merge into this file rather than replacing it.
    writeFileSync(
      join(configDir, '.claude.json'),
      `${JSON.stringify({ hasCompletedOnboarding: true }, null, 2)}\n`,
      {
        mode: 0o600,
      },
    );
    installStatusLine(configDir); // live-usage capture (context fill, cost)
    installStatusHooks(configDir); // hook-driven running ⇄ waiting_input signals
  },

  // Claude Code's own default config directory.
  importExample: '~/.claude',

  async importConfigDir(sourceDir, configDir) {
    // Bytes are copied opaquely — nothing is parsed except .claude.json,
    // which needs the same onboarding seed as a fresh dir. On macOS the
    // OAuth token is keychain-bound to the ORIGINAL dir path and does not
    // travel; checkLoggedIn reports the truth afterwards.
    await cp(sourceDir, configDir, { recursive: true });
    const stateFile = join(configDir, '.claude.json');
    let state: Record<string, unknown> = {};
    if (existsSync(stateFile)) {
      try {
        state = JSON.parse(readFileSync(stateFile, 'utf8')) as Record<string, unknown>;
      } catch {
        // An unreadable state file gets replaced by the minimal seed.
      }
    }
    state['hasCompletedOnboarding'] = true;
    writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    // cp keeps a symlinked settings.json as a link; Puddle writes a regular copy.
    materialiseSettingsLink(configDir);
    installStatusLine(configDir); // respects an imported account's own statusLine
    installStatusHooks(configDir); // additive beside any imported hooks
  },

  acceptSkipPermissions(account) {
    // The user has opened the profile skip-permissions gate (SPEC §11) — the
    // human confirmation. Record Claude's dangerous-mode disclaimer acceptance
    // so `--dangerously-skip-permissions` actually bypasses prompts; otherwise
    // 2.1.x downgrades it to default in a non-interactive PTY. Merge so
    // oauthAccount and everything else in .claude.json survive.
    const file = join(account.config_dir, '.claude.json');
    let state: Record<string, unknown> = {};
    if (existsSync(file)) {
      try {
        state = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      } catch {
        // An unreadable file is replaced by the minimal record.
      }
    }
    state['bypassPermissionsModeAccepted'] = true;
    writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  },

  async checkLoggedIn(account) {
    // The daemon's environment, for owners who launch on an API key. Only an
    // answer the CLI gave counts (K21 review): a check that did not answer
    // rejects, so callers leave the stored flag alone (`readAuthStatus`).
    return readAuthStatus(account.config_dir, agentEnv(claudeAccountEnv(account.config_dir)));
  },

  async checkSubscriptionLogin(account) {
    // `auth status` with the usage probe's scrubbed environment (`scrubbedEnv`,
    // Windows-aware), so an API key in the daemon's environment cannot
    // describe the wrong login (D9).
    return readAuthStatus(account.config_dir, scrubbedEnv(account.config_dir));
  },

  connectors: { manageUrl: CLAUDE_CONNECTORS_URL, list: listClaudeConnectors },

  discoverSessionRef(worktreePath, account) {
    return discoverClaudeRef(account.config_dir, worktreePath);
  },

  mcpServerCommands: claudeMcpServerCommands,

  shellWrapper: isClaudeShellWrapper,

  async hasConversation(ref, account) {
    if (
      (await observeClaudeJobs(account.config_dir)).some(
        (job) => job.ref === ref || job.launchRef === ref,
      )
    )
      return true;
    const projectsDir = join(account.config_dir, 'projects');
    if (!existsSync(projectsDir)) return false;
    return readdirSync(projectsDir).some((dir) =>
      existsSync(join(projectsDir, dir, `${ref}.jsonl`)),
    );
  },

  sessionTitle(ref, account) {
    return transcriptEntry(account.config_dir, ref)?.title ?? null;
  },

  async notificationOutput(ref, account) {
    // The shared asynchronous lookup; discovery remains metadata-only.
    const path = await locateClaudeTranscript(account.config_dir, ref);
    if (!path) return null;
    return lastJsonlOutput(path, (record) => {
      const message = record.message as { content?: unknown } | undefined;
      const text = claudeContentText(message?.content);
      if (record.type === 'assistant' && text) return text;
      if (record.type === 'user' && text) return null;
      return undefined;
    });
  },

  chatTranscript: claudeChatTranscript,

  // The dialog layout behind it is fact R9 and unconfirmed: see prompt-dialog.ts.
  promptAnswer: claudePromptAnswer,

  // Whether Claude activates the project style is fact R28 and unconfirmed: see chat-project.ts.
  chatProjectSeed: claudeChatProjectSeed,

  // Fixed text pinned by digest. Whether Claude honours the edit rules is fact H11, open: see continue.ts.
  continueSeed: claudeContinueSeed,

  // Artifact chat prompts (A3). Whether a launch prompt counts as typed is fact F1, open: see artifacts.ts.
  artifactChatPrompt: claudeArtifactChatPrompt,

  // Lists the folders that exist. Where Claude writes memory is fact H10, open: see memory.ts.
  memoryPlaces: (input) => claudeMemoryPlaces(input),

  async exportTranscript(ref, account) {
    const projectsDir = join(account.config_dir, 'projects');
    if (!existsSync(projectsDir)) return '';
    for (const dir of readdirSync(projectsDir)) {
      const path = join(projectsDir, dir, `${ref}.jsonl`);
      if (existsSync(path)) return renderTranscript(path);
    }
    return '';
  },

  sessionActivityAt(ref, account) {
    const entry = transcriptEntry(account.config_dir, ref);
    return entry ? new Date(entry.mtimeMs) : null;
  },

  usageStats(account, attribution) {
    return claudeUsage(account.config_dir, attribution);
  },

  liveUsage(account) {
    return readLiveUsage(account.config_dir);
  },

  // Shared conversation store hooks (Workstream S); see share.ts for the
  // pinned verification block. Consequence: after adoption every account of the
  // profile reads the SAME conversation JSONLs through its symlink, so
  // hasConversation reports identical conversations for them all. usageStats
  // credits each record to one account by its time (K18, usage attribution).
  conversationShare: claudeConversationShare,
  carryAccountState: carryClaudeAccountState,
  // The folder trust question; the record's shape is unverified (folder-trust.ts).
  folderTrust: claudeFolderTrust,
  sharedConfig: claudeSharedConfig,
  // The past-chat search skill (SPEC §5, "History skill"): declaring it makes
  // interactive Claude runtimes eligible for a history grant (M12a), and the
  // hook keeps Puddle's copy in each Puddle-owned account (M14a).
  declaresHistorySkill: true,
  reconcileHistorySkill: (account, enabled, context) =>
    reconcileClaudeHistorySkill(account.config_dir, enabled, context),
  // The puddle-peers skill (peer agents X18): the static peer guide with the
  // launcher, in the account's own skills folder.
  peerGuidanceTarget: (account) => ({
    kind: 'skill',
    root: join(account.config_dir, 'skills'),
    reconcile: (enabled, context) => reconcileClaudePeerSkill(account.config_dir, enabled, context),
  }),

  conversationDiscovery: {
    watchRoots: (account) => [
      join(account.config_dir, 'projects'),
      join(account.config_dir, 'jobs'),
    ],
    discover: (account) => discoverClaudeConversations(account.config_dir),
  },
  lifecycleSignals: true,
  resumeRuntimeProtocol(ref, account) {
    return claudeJobRuntimeProtocol(account.config_dir, ref);
  },
  checkLifecycleSupport: (account) =>
    lifecycleVersionAtLeast(
      'claude',
      ['--version'],
      [2, 1, 238],
      { ...CLAUDE_AGENT_VIEW_OFF },
      false,
      account.config_dir,
    ),

  subscriptionUsage(account) {
    return fetchSubscriptionUsage(account);
  },

  readSubscriptionUsage(account, options) {
    return readSubscriptionUsage(account, options);
  },

  clearAccountCaches(account) {
    clearSubscriptionUsage(account);
  },

  liveRateLimits(account) {
    const limits = readLiveRateLimits(account.config_dir);
    if (!limits) return null;
    const windows = (['five_hour', 'seven_day'] as const).flatMap((key) => {
      const window = limits[key];
      return window ? [{ key, ...window }] : [];
    });
    return { captured_at: limits.captured_at, windows };
  },

  // Which windows and limits hold one model only (K19, seen on 2.1.303): usage-scopes.ts.
  usageScopes: claudeUsageScopes,

  reconcileConfigDir(account) {
    // Bring pre-existing accounts up to the current setup (idempotent, and
    // it never clobbers a status line or hooks the account already defines).
    if (existsSync(account.config_dir)) {
      // Accounts imported before the link guard can still hold a symlinked
      // settings.json; replace it so the installers and turn hooks can write.
      materialiseSettingsLink(account.config_dir);
      installStatusLine(account.config_dir);
      installStatusHooks(account.config_dir);
      // Windows turn hooks name a launching owner's node.exe; refresh it (POSIX: no-op).
      refreshClaudeTurnHooks(account.config_dir);
    }
  },

  applyTranscriptRetention(account, days) {
    applyClaudeRetentionFloor(account.config_dir, days);
  },

  transcriptRetentionDays(account) {
    return readClaudeRetention(account.config_dir);
  },

  launchArgs(opts) {
    return [
      ...(opts.commandArgs ?? []),
      '--session-id',
      opts.sessionId,
      ...launchSettingsArgs(opts.configDir, opts.sessionId),
      ...(opts.skipPermissions ? ['--dangerously-skip-permissions'] : []),
      ...claudeLaunchOptionArgs(opts),
      ...(opts.prompt !== undefined ? [opts.prompt] : []),
    ];
  },

  resumeArgs(ref, opts) {
    return [
      ...(opts.commandArgs ?? []),
      '--resume',
      ref,
      ...launchSettingsArgs(opts.configDir, opts.sessionId),
      ...(opts.skipPermissions ? ['--dangerously-skip-permissions'] : []),
      ...claudeLaunchOptionArgs(opts),
      ...(opts.prompt !== undefined ? [opts.prompt] : []),
    ];
  },

  launchOptions: CLAUDE_LAUNCH_OPTIONS,
  withoutLaunchOptionArgs: claudeWithoutLaunchOptionArgs,

  loginArgs() {
    // The bare TUI, not `auth login` (decision 2026-08-05, verified 2.1.223):
    // `auth login` has NO method picker — it goes straight to the Claude
    // subscription OAuth flow, and Console (API billing) / SSO are reachable
    // only via its --console/--sso flags. The TUI's own login screen ("Select
    // login method") offers the choice, so the login PTY runs the full TUI —
    // hasCompletedOnboarding is already seeded, so an unauthenticated launch
    // lands on that screen directly. The cost: after sign-in it sits in the
    // REPL rather than exiting, so loginHint tells the user how to leave, and
    // the accounts route verifies `auth status` on exit rather than trusting
    // exit code 0 (quitting WITHOUT signing in also exits cleanly).
    return [];
  },
  loginHint:
    'A first sign-in closes this window by itself. Already signed in and switching accounts? Type /login, then type /exit (or press Ctrl+C twice) when you are done.',

  loginEvidence(account) {
    // Metadata only (K21): the login watch never opens these. A sign-in writes
    // `oauthAccount` into .claude.json (see the header, verified 2.1.223) and,
    // where no keychain holds the token, the credential file .credentials.json
    // (Linux and Windows). That file name is the one settings-link.ts refuses
    // to follow. Neither was watched against a live sign-in in this work
    // (2026-12-13): `auth status` still decides, after either changes.
    return [
      join(account.config_dir, '.credentials.json'),
      join(account.config_dir, '.claude.json'),
    ];
  },

  async resolveSessionRef(opts) {
    return opts.sessionId; // preset via --session-id
  },

  statusPatterns: {
    // Initial heuristics for the 2.1.x TUI; refine during the Phase 1
    // acceptance run against real output. The bordered input box renders
    // "│ >" when idle; "esc to interrupt" is shown while working.
    waitingInput: [/│\s?>/],
    busy: [/esc to interrupt/i],
    limitReached: CLAUDE_LIMIT_TEXT,
    limitFailure: [/rate_limit/i, ...CLAUDE_LIMIT_TEXT],
  },
};

/**
 * Transcript lookup cache backing `sessionTitle` and `sessionActivityAt`,
 * keyed by `${configDir}:${ref}`. The title-refresh loop calls these every
 * few seconds per live agent, so the steady state must be one `stat` — the
 * path resolution (a readdir sweep) and the title scan (a 128 KiB read+parse)
 * only re-run when (size, mtimeMs) changed. A vanished file drops its entry
 * and re-resolves, so a transcript moved between config dirs is found again.
 */
interface TranscriptEntry {
  path: string;
  size: number;
  mtimeMs: number;
  title: string | null;
}
const transcriptCache = new Map<string, TranscriptEntry>();

function findTranscript(configDir: string, ref: string): string | null {
  // The path cache is shared with the asynchronous `locateClaudeTranscript`.
  const known = cachedTranscriptPath(configDir, ref);
  if (known && existsSync(known)) return known;
  const projectsDir = join(configDir, 'projects');
  if (!existsSync(projectsDir)) return null;
  for (const dir of readdirSync(projectsDir)) {
    const path = join(projectsDir, dir, `${ref}.jsonl`);
    if (existsSync(path)) {
      rememberTranscriptPath(configDir, ref, path);
      return path;
    }
  }
  return null;
}

function transcriptEntry(configDir: string, ref: string): TranscriptEntry | null {
  const cacheKey = `${configDir}:${ref}`;
  const cached = transcriptCache.get(cacheKey);
  if (cached) {
    try {
      const stats = statSync(cached.path);
      if (stats.size === cached.size && stats.mtimeMs === cached.mtimeMs) return cached;
      const fresh: TranscriptEntry = {
        path: cached.path,
        size: stats.size,
        mtimeMs: stats.mtimeMs,
        title: readSessionTitle(cached.path),
      };
      transcriptCache.set(cacheKey, fresh);
      return fresh;
    } catch {
      transcriptCache.delete(cacheKey); // gone — fall through and re-resolve
    }
  }
  const path = findTranscript(configDir, ref);
  if (path === null) return null;
  try {
    const stats = statSync(path);
    const entry: TranscriptEntry = {
      path,
      size: stats.size,
      mtimeMs: stats.mtimeMs,
      title: readSessionTitle(path),
    };
    transcriptCache.set(cacheKey, entry);
    return entry;
  } catch {
    return null;
  }
}

/** Bounded window read for the transcript title scan (large transcripts). */
const TITLE_WINDOW = 128 * 1024;

/**
 * The session's own name from its transcript: the last explicit `agent-name`
 * (the user named it) if present, else the last generated `ai-title` — what
 * Claude Code's resume picker shows. Normalised to a single ≤80-char line;
 * null when absent (e.g. before the first exchange).
 *
 * Verified against Claude Code 2.1.210 (2026-07-14): the transcript carries
 * `{type:"ai-title", aiTitle}` shortly after the first exchange and, when the
 * session is named, `{type:"agent-name", agentName}`. A regenerated title is
 * appended, so the newest lives near the tail; the first lands early (~line
 * 15). We read a bounded tail window and fall back to the head only when a
 * since-grown transcript's tail holds no title line — so an early title is
 * never lost, and the read stays bounded regardless of file size.
 */
function readSessionTitle(path: string): string | null {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return null;
  }
  try {
    const size = fstatSync(fd).size;
    let title = pickTitle(readTranscriptChunk(fd, Math.max(0, size - TITLE_WINDOW), TITLE_WINDOW));
    if (title === null && size > TITLE_WINDOW)
      title = pickTitle(readTranscriptChunk(fd, 0, TITLE_WINDOW));
    return title;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

function readTranscriptChunk(fd: number, start: number, length: number): string {
  const buf = Buffer.allocUnsafe(length);
  const read = readSync(fd, buf, 0, length, start);
  return buf.toString('utf8', 0, read);
}

/** Newest agent-name (preferred) or ai-title in a transcript chunk, normalised. */
function pickTitle(text: string): string | null {
  let aiTitle: string | null = null;
  let agentName: string | null = null;
  for (const line of text.split('\n')) {
    if (!line.includes('"ai-title"') && !line.includes('"agent-name"')) continue;
    try {
      const rec = JSON.parse(line) as { type?: string; aiTitle?: unknown; agentName?: unknown };
      if (rec.type === 'ai-title' && typeof rec.aiTitle === 'string') aiTitle = rec.aiTitle;
      else if (rec.type === 'agent-name' && typeof rec.agentName === 'string')
        agentName = rec.agentName;
    } catch {
      // Partial line at a window boundary — ignore.
    }
  }
  const raw = agentName ?? aiTitle;
  if (raw === null) return null;
  const norm = raw.trim().replace(/\s+/g, ' ').slice(0, 80);
  return norm === '' ? null : norm;
}

interface ClaudeCatalogueCacheEntry {
  size: number;
  mtimeMs: number;
  conversation: import('../adapter.js').NativeConversation;
}

const claudeCatalogueCache = new Map<string, ClaudeCatalogueCacheEntry>();

/**
 * Account-wide Claude catalogue. Directory/stat work is asynchronous and an
 * unchanged transcript costs no reads; changed files use bounded head/tail
 * windows for cwd/title metadata only.
 */
async function discoverClaudeConversations(
  configDir: string,
): Promise<import('../adapter.js').NativeConversation[]> {
  await new Promise<void>((resolve) => setImmediate(resolve));
  const files: string[] = [];
  for await (const path of transcriptFiles(configDir)) {
    if (transcriptRef(path)) files.push(path);
  }
  const live = new Set(files);
  for (const path of claudeCatalogueCache.keys()) {
    if (!live.has(path)) claudeCatalogueCache.delete(path);
  }
  const out: import('../adapter.js').NativeConversation[] = [];
  for (let offset = 0; offset < files.length; offset += 32) {
    const batch = await Promise.all(files.slice(offset, offset + 32).map(readClaudeMetadata));
    for (const metadata of batch) if (metadata) out.push(metadata);
  }
  const merged = new Map(out.map((row) => [row.ref, row]));
  for (const job of await observeClaudeJobs(configDir)) {
    const transcript = merged.get(job.ref);
    merged.set(job.ref, {
      ref: job.ref,
      cwd: job.cwd,
      title: transcript?.title ?? job.title,
      parentRef: job.parentRef,
      createdAt: job.createdAt,
      updatedAt: transcript?.updatedAt ?? job.updatedAt,
      lastPromptAt: transcript?.lastPromptAt,
      background: job.backend === 'daemon' && job.parentRef !== null,
    });
  }
  return [...merged.values()].sort(
    (a, b) => Date.parse(b.updatedAt ?? '') - Date.parse(a.updatedAt ?? ''),
  );
}

async function readClaudeMetadata(
  path: string,
): Promise<import('../adapter.js').NativeConversation | null> {
  try {
    const stats = await stat(path);
    const cached = claudeCatalogueCache.get(path);
    if (cached && cached.size === stats.size && cached.mtimeMs === stats.mtimeMs) {
      return cached.conversation;
    }
    const handle = await open(path, 'r');
    try {
      const head = await transcriptHead(handle);
      // Startup hooks can leave a small JSONL containing only bookkeeping.
      // Only classify a complete, understood file as empty; large/truncated
      // transcripts and native background jobs retain their existing behaviour.
      if (Buffer.byteLength(head) === stats.size) {
        let empty = true;
        for (const line of head.split('\n').filter((line) => line.trim())) {
          try {
            const record: unknown = JSON.parse(line);
            if (
              !record ||
              typeof record !== 'object' ||
              !('type' in record) ||
              !(
                [
                  'progress',
                  'file-history-snapshot',
                  'queue-operation',
                  'last-prompt',
                  'custom-title',
                  'agent-name',
                  'ai-title',
                ].includes(String(record.type)) ||
                (record.type === 'system' &&
                  'subtype' in record &&
                  ['bridge_status', 'init'].includes(String(record.subtype)))
              )
            ) {
              empty = false;
              break;
            }
          } catch {
            empty = false;
            break;
          }
        }
        if (empty) return null;
      }
      let cwd: string | null = null;
      for (const line of head.split('\n').slice(0, 20)) {
        try {
          const record = JSON.parse(line) as { cwd?: unknown };
          if (typeof record.cwd === 'string') {
            cwd = record.cwd;
            break;
          }
        } catch {
          /* partial boundary line */
        }
      }
      if (cwd === null) return null;
      const tailStart = Math.max(0, stats.size - TITLE_WINDOW);
      const tailBuffer = Buffer.allocUnsafe(Math.min(TITLE_WINDOW, Math.max(1, stats.size)));
      const tailRead = await handle.read(tailBuffer, 0, tailBuffer.length, tailStart);
      const tail = tailBuffer.toString('utf8', 0, tailRead.bytesRead);
      const lines = tail.split('\n');
      if (tailStart) lines.shift();
      const lastPromptAt = lastJsonlValue(lines, (record) => {
        if (record.type !== 'user' || record.isMeta || record.isSidechain) return;
        const message = record.message as { content?: unknown } | undefined;
        const content = message?.content;
        if (
          (typeof content === 'string' && content.trim()) ||
          (Array.isArray(content) &&
            content.some((item) => item?.type === 'text' && typeof item.text === 'string'))
        )
          return transcriptTimestamp(record.timestamp);
      });
      const conversation = {
        ref: transcriptRef(path)!,
        cwd,
        title: pickTitle(tail) ?? pickTitle(head),
        parentRef: null,
        createdAt: stats.birthtime.toISOString(),
        updatedAt: stats.mtime.toISOString(),
        lastPromptAt: lastPromptAt ?? undefined,
      } satisfies import('../adapter.js').NativeConversation;
      claudeCatalogueCache.set(path, { size: stats.size, mtimeMs: stats.mtimeMs, conversation });
      return conversation;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/**
 * The conversation as readable text for a cross-agent hand-off (SPEC §5).
 * User and assistant text only: thinking blocks are the agent's private
 * reasoning (tier 2 is "degraded by design") and tool payloads are bulky, so a
 * run of them collapses to a single count line.
 */
function renderTranscript(path: string): string {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    return '';
  }
  const out: string[] = [];
  let toolCalls = 0;
  const flushTools = () => {
    if (toolCalls > 0) out.push(`_(ran ${toolCalls} tool call${toolCalls === 1 ? '' : 's'})_`);
    toolCalls = 0;
  };
  for (const line of raw.split('\n')) {
    if (line === '') continue;
    let record: { type?: string; message?: { role?: string; content?: unknown } };
    try {
      record = JSON.parse(line) as typeof record;
    } catch {
      continue; // a partial trailing line from a live writer
    }
    if (record.type !== 'user' && record.type !== 'assistant') continue;
    const text = transcriptText(record.message?.content, () => toolCalls++);
    if (text === '') continue;
    flushTools();
    out.push(`## ${record.type === 'user' ? 'User' : 'Assistant'}\n\n${text}`);
  }
  flushTools();
  return out.join('\n\n');
}

/** Plain text of a message's content, counting tool uses via `onTool`. */
function transcriptText(content: unknown, onTool: () => void): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue;
    const { type, text } = block as { type?: string; text?: string };
    if (type === 'tool_use' || type === 'tool_result') onTool();
    else if (type === 'text' && typeof text === 'string' && text.trim() !== '') {
      parts.push(text.trim());
    }
    // 'thinking' / 'redacted_thinking' deliberately dropped.
  }
  return parts.join('\n\n');
}

/**
 * `claude auth status` for one account, in `env`. Counted as account activity,
 * so shared config never rewrites `.claude.json` under it (`accounts/probes.ts`).
 * Only an answer that ran and parsed says logged in or out: a timeout, a
 * signal, a missing binary or unreadable output throws a fixed error, so
 * callers report a failed check and no output reaches a message. Verified on
 * 2.1.303 (Linux, and `claude.exe` on Windows): a logged-out `auth status`
 * prints `"loggedIn": false` and exits 1, and a logged-in one exits 0. So a
 * non-zero exit counts only when its answer says logged out. A non-zero exit
 * that claims a login is a failed check. The caught error holds the process
 * output, so it is never rethrown or attached as a cause: only its exit state
 * and stdout are read here.
 */
async function readAuthStatus(configDir: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  let stdout: string | null = null;
  let exitedZero = true;
  try {
    ({ stdout } = await withAccountProbe(configDir, () =>
      execAgent('claude', ['auth', 'status'], { env, timeout: 15_000 }),
    ));
  } catch (error) {
    exitedZero = false;
    const failure = error as {
      code?: unknown;
      killed?: unknown;
      signal?: unknown;
      stdout?: unknown;
    };
    const ranToExit =
      typeof failure.code === 'number' && failure.killed !== true && failure.signal == null;
    if (ranToExit && typeof failure.stdout === 'string') stdout = failure.stdout;
  }
  if (stdout === null) throw new Error('claude auth status did not complete');
  let loggedIn: unknown;
  try {
    loggedIn = (JSON.parse(stdout) as { loggedIn?: unknown } | null)?.loggedIn;
  } catch {
    loggedIn = undefined;
  }
  if (typeof loggedIn !== 'boolean') throw new Error('claude auth status answer unreadable');
  if (!exitedZero && loggedIn) throw new Error('claude auth status did not complete');
  return loggedIn;
}
