import { prepareCodexHeadless } from './headless.js';
import { CODEX_TURN_FAILURE_REASONS } from './turn-errors.js';
import { statSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { agentEnv, execAgent } from '../agent-process.js';
import type { AgentAdapter, NativeConversation } from '../adapter.js';
import { matchesAgentProcess } from '../process-match.js';
import {
  allRollouts,
  cachedRolloutPath,
  renderRollout,
  rolloutForRef,
  rolloutLastPrompt,
  rolloutsFor,
} from './rollout.js';
import { codexThread, codexThreadIndex, threadTitle } from './threads.js';
import { prepareCodexLaunch } from './launch.js';
import { codexCommandFlagIssue, codexPromptsRestoreRefusal } from './permissions.js';
import { CODEX_LOGIN_FOLDER, codexLoginHint } from './login.js';
import { CODEX_PEER_INSTRUCTIONS_FILE, reconcileCodexPeerGuidance } from './peer-guidance.js';
import { lastJsonlOutput } from '../notification-output.js';
import {
  CODEX_LAUNCH_OPTIONS,
  CODEX_SPEND_CAP,
  codexLaunchOptionArgs,
  codexWithoutLaunchOptionArgs,
  codexLaunchRefusal,
} from './launch-options.js';

const SESSION_START_WINDOW_MS = 5 * 60 * 1000;

/**
 * Codex adapter.
 *
 * Flags and storage re-verified against codex-cli 0.147.0 (2026-08-12),
 * `--help` plus live rollout metadata:
 * - `CODEX_HOME` relocates config, sessions and credentials together (verified:
 *   the CLI warns when the path is missing and creates its `tmp/` there). One
 *   variable is enough, unlike opencode.
 * - `--dangerously-bypass-approvals-and-sandbox` is the skip-permissions flag.
 *   **`--yolo` does NOT exist in 0.147.0** despite appearing in older docs;
 *   only the long form is accepted (0.177.4 adds `--yolo` as an alias).
 *   `resume` accepts the flag too, so launchArgs and resumeArgs pass it.
 * - Remote resume and permissions (K25, source read through the GitHub API at
 *   rust-v0.147.0, 0.153.4, 0.154.0 and 0.177.4, 2026-12-13). From 0.154.0 a
 *   `--remote` TUI refuses any explicit permission override on a resume or
 *   fork and restores the thread's saved permissions, so the lifecycle bridge
 *   strips those flags from every remote launch and sets the permissions on
 *   the app-server request instead, checking each reply (permissions.ts). A
 *   resume that would turn skip-permissions off is refused on 0.154+
 *   (`promptsRestoreRefusal`). Before 0.154.0 nothing changes. The
 *   `--no-daemon` fallback (0.164+) is the embedded app-server, which accepts
 *   the flag and sends it, so it keeps resumeArgs as they are.
 * - Headless `codex exec resume` (exec/src/lib.rs at 0.177.4): no remote
 *   refusal. The bypass flag is one of exec's global arguments, so
 *   `exec resume --json --dangerously-bypass-approvals-and-sandbox <ref> -` is
 *   accepted and sent as explicit Never plus DangerFullAccess. Without it, exec
 *   resume sends approval and sandbox only when set explicitly, so the thread
 *   keeps its saved settings. At 0.147.0, 0.153.4 and 0.154.0 it still sent
 *   the account's resolved approval and sandbox on every resume (read
 *   2026-12-13). headless.ts is unchanged. A skip-off resume of a conversation
 *   that ran without prompts is refused from 0.154 by the same daemon check.
 * - Model and effort (peer agents X4, codex-cli 0.177.4): `-m <model>` and
 *   `-c model_reasoning_effort=<level>`, `-c` labelled deprecated there, on
 *   launch, resume, `exec` and `exec resume` (launch-options.ts).
 * - Peer guidance (peer agents X19): `<CODEX_HOME>/AGENTS.md`, created only
 *   when absent (peer-guidance.ts). The facts it rests on, XF5, XF6, XF7 and
 *   XF9, were observed on codex-cli 0.177.4 on Windows (2026-12-21): the
 *   prompt preview read a home `AGENTS.md` and showed `-c
 *   developer_instructions` on a fresh launch only. No Codex version was run
 *   for X19. No `-c developer_instructions` is passed, so launchArgs and
 *   resumeArgs are unchanged by it.
 * - `codex resume [SESSION_ID] [PROMPT]` — both positional; also `--last`,
 *   `--all`. Flags are emitted before the positionals.
 * - Login runs the bare TUI (see loginArgs); `codex login status` **exits 1
 *   when logged out** (verified) and 0 when logged in, so the exit code alone
 *   drives checkLoggedIn — no output parsing. `codex login` was used through
 *   v0.0.31 but starts the browser OAuth flow and its localhost callback
 *   server ON THE DAEMON HOST while rendering nothing in the PTY — from a
 *   remote frontend the login dialogue was an empty terminal.
 * - Session ids are NOT presettable: codex mints its own rollout id, so
 *   `presetSessionId: false` and `agent_session_ref !== sessions.id` — the
 *   first adapter where those diverge. resolveSessionRef polls in the
 *   background for the state index, excluding every top-level ref present
 *   before launch, so session creation never waits for the poll. The
 *   index is the primary source because it appears before a large rollout's
 *   first JSONL line is readable; rollout scanning is the compatibility
 *   fallback. Codex also writes sub-agent rows/rollouts with the same cwd;
 *   `thread_source` / `parent_thread_id` excludes those.
 * - Rollouts live at `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl`
 *   (verified against real files). Line 1 is a `session_meta` record whose
 *   payload carries `id` and **`cwd`** — the field conversation lookup matches.
 *
 * - Session NAMES live in `$CODEX_HOME/state_<n>.sqlite` (`threads.name`), not in
 *   the rollout — see codex-threads.ts. Without reading it a codex session has
 *   no `agent_title` at all and falls back to the terminal title, which codex
 *   sets to the working directory's basename, so every session in a repo showed
 *   the same static name and a rename never appeared.
 *
 * No `conversationShare`: rollouts are date-bucketed files, not per-conversation
 * directories, so the Workstream S store model does not apply and
 * `migratableSessions` is false (tier-1 migration returns the documented
 * `409 migration_unsupported`; tier-2 hand-off still works).
 */
export const codex: AgentAdapter = {
  // The detached fork viewer is a /bin/sh programme; Windows hosts keep forks
  // and fresh chats in the main terminal until a Node viewer exists.
  detachedForks: process.platform !== 'win32',
  scriptedTurns: true,
  // Peer agents X40 (roadmap D35, XF21): in real run 2 two interactive Codex
  // 0.177.4 children under the lifecycle bridge on Windows, launched with no
  // launch prompt, answered their first exact ask 3.6 s and 3.9 s after it was
  // created. So a Codex peer child keeps X37's start with no join note.
  promptlessAsk: 'codex-cli 0.177.4 under the lifecycle bridge on Windows, real run 2',
  // Peer agents XF9, observed on codex-cli 0.177.4 on Windows: Codex names its
  // shell `powershell` and runs each command as `powershell.exe -Command` under
  // Windows PowerShell 5.1, which has no `&&`. So the live peer guide gives a
  // Codex chat on Windows only the PowerShell form, one call with no `&&`.
  windowsCommandShell: 'powershell',
  // Peer agents X19: the pointer in `<CODEX_HOME>/AGENTS.md`, created only when
  // absent, never over an owner's file, and removed only while it matches its
  // ledger. The core runs it before every launch and resume (peer-guidance.ts).
  peerGuidanceTarget: (account) => ({
    kind: 'instructions',
    file: join(account.config_dir, CODEX_PEER_INSTRUCTIONS_FILE),
    reconcile: (enabled, context) =>
      reconcileCodexPeerGuidance(account.config_dir, enabled, context),
  }),
  // Peer agents X38: the Codex control's own texts and their reasons, such as
  // real run 1's "Human or native input interrupted the automated turn".
  turnFailureReasons: CODEX_TURN_FAILURE_REASONS,
  prepareHeadlessLaunch: prepareCodexHeadless,
  id: 'codex',
  displayName: 'Codex',
  binary: 'codex',
  matchesProcess: (command) =>
    matchesAgentProcess(command, 'codex', ['@openai/codex/bin/codex.js']),
  capabilities: {
    resume: true,
    presetSessionId: false,
    skipPermissions: true,
    migratableSessions: false,
  },

  env(account) {
    // Codex 0.157.1 (live copy probe): outside tmux, native clipboard success
    // skips OSC 52 unless SSH_TTY or SSH_CONNECTION is present. A supervised
    // daemon normally has neither, even when its viewers connect over SSH.
    // Mark this browser-backed TUI as remote-capable so copies also reach the
    // viewing terminal. An empty presence-only marker invents no SSH endpoint
    // or tty path; preserve an actual inherited SSH_TTY when one exists.
    // The separate lifecycle app-server does not receive this marker.
    // Windows hosts keep the same rule; whether Codex there skips OSC 52 the
    // same way is unverified (no live Codex was available to check).
    return { CODEX_HOME: account.config_dir, SSH_TTY: process.env['SSH_TTY'] ?? '' };
  },

  // K25: Codex 0.154+ resumes with the permissions the conversation saved (permissions.ts).
  promptsRestoreRefusal: (account) => codexPromptsRestoreRefusal(account),

  // Peer agents X4: the stored model and effort, on every launch and every
  // resume, because a Codex chat does not keep them (launch-options.ts).
  launchOptions: CODEX_LAUNCH_OPTIONS,
  withoutLaunchOptionArgs: codexWithoutLaunchOptionArgs,
  commandFlagIssue: codexCommandFlagIssue,
  launchRefusal: codexLaunchRefusal,

  launchArgs(opts) {
    return [
      ...(opts.commandArgs ?? []),
      ...(opts.skipPermissions ? ['--dangerously-bypass-approvals-and-sandbox'] : []),
      ...codexLaunchOptionArgs(opts),
      ...(opts.prompt !== undefined ? [opts.prompt] : []),
    ];
  },

  resumeArgs(ref, opts) {
    // `resume [SESSION_ID] [PROMPT]`: flags first, then the positionals in order.
    return [
      ...(opts.commandArgs ?? []),
      'resume',
      ...(opts.skipPermissions ? ['--dangerously-bypass-approvals-and-sandbox'] : []),
      ...codexLaunchOptionArgs(opts),
      ref,
      ...(opts.prompt !== undefined ? [opts.prompt] : []),
    ];
  },

  loginArgs() {
    // The bare TUI, not `codex login` (decision 2026-08-06, matching the
    // claude-code login): an unauthenticated bare `codex` renders its own
    // sign-in screen IN the PTY (ChatGPT sign-in or API key), where `codex
    // login` only opened a browser + callback server on the daemon host and
    // showed nothing — an empty login dialogue from any remote frontend. The
    // clean exit is verified via `login status` (accounts route), never
    // assumed. Confirm the first-run screen against a live codex in the
    // Phase 7 acceptance run.
    return [];
  },
  // K25: in an empty folder of the account's, and on Windows the hint names the
  // sandbox prompt Codex may show after sign-in, which Puddle never answers (login.ts).
  loginFolder: CODEX_LOGIN_FOLDER,
  loginHint: codexLoginHint(process.platform),

  loginEvidence(account) {
    // Metadata only (K21): the login watch never opens it. CODEX_HOME holds
    // the credentials (verified 0.147.0, header). The file name auth.json was
    // not checked against a live CLI in this work (2026-12-13): if it differs,
    // the watch falls back to the login's ending, and `login status` decides.
    return [join(account.config_dir, 'auth.json')];
  },

  async checkLoggedIn(account) {
    // Exits 0 logged in, 1 logged out (verified 0.146.0). Only those two are
    // answers (K21 review): a timeout, a signal, a missing binary or any other
    // exit is a check that did not answer, and rejects with a fixed message,
    // so callers leave the stored flag alone. The caught error holds the
    // process output, so it is never rethrown.
    const failure = await execAgent('codex', ['login', 'status'], {
      env: agentEnv({ CODEX_HOME: account.config_dir }),
      timeout: 15_000,
    }).then(
      () => null,
      (error: unknown) => error as { code?: unknown; killed?: unknown; signal?: unknown },
    );
    if (failure === null) return true;
    if (failure.code === 1 && failure.killed !== true && failure.signal == null) return false;
    throw new Error('codex login status did not answer');
  },

  async existingSessionRefs(worktreePath, account) {
    return new Set(
      (await codexSessionsFor(account.config_dir, worktreePath)).map((meta) => meta.id),
    );
  },

  async resolveSessionRef(opts, account, excludeRefs = new Set()) {
    // The state row normally appears before session_meta is readable. Keep a
    // bounded fallback wait for older schemas/index failures; the coordinator
    // does not persist the unresolved puddle-id placeholder and retries safely
    // on status/title refreshes (with resume recovery as the final backstop).
    const launchedAt = new Date().toISOString();
    const deadline = Date.now() + 10_000;
    for (;;) {
      const ref = (await codexSessionsFor(account.config_dir, opts.worktreePath)).find(
        (session) => !excludeRefs.has(session.id),
      )?.id;
      if (ref !== undefined) return ref;
      if (Date.now() >= deadline) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    // A readable but stale/partial state index is unusual; make one asynchronous
    // rollout fallback attempt at the deadline before leaving capture late.
    const fallback = rolloutBornFor(
      (await codexSessionsFor(account.config_dir, opts.worktreePath, true)).filter(
        (session) => !excludeRefs.has(session.id),
      ),
      launchedAt,
    );
    if (fallback !== undefined) return fallback.id;
    // Placeholder: hasConversation() reports it missing, so resume recovers the
    // real ref through discoverSessionRef rather than failing outright.
    return opts.sessionId;
  },

  async discoverSessionRef(worktreePath, account, context) {
    const createdAt = context?.nativeCreatedAt ?? context?.createdAt;
    let candidates = (await codexSessionsFor(account.config_dir, worktreePath)).filter(
      (meta) => !context?.excludeRefs?.has(meta.id),
    );
    let match = createdAt === undefined ? candidates[0] : rolloutBornFor(candidates, createdAt);
    if (match !== undefined) return match.id;
    candidates = (await codexSessionsFor(account.config_dir, worktreePath, true)).filter(
      (meta) => !context?.excludeRefs?.has(meta.id),
    );
    match = createdAt === undefined ? candidates[0] : rolloutBornFor(candidates, createdAt);
    if (match !== undefined) return match.id;
    if (context === undefined) return null;
    const recoveryCreatedAt = context.nativeCreatedAt ?? context.createdAt;

    // Compatibility for sessions born during the v0.0.56 remote-bridge cwd
    // regression. Their thread is real but recorded under the daemon cwd, so
    // a worktree-scoped recovery can never find it. Creation-time uniqueness
    // plus other-session exclusions make the account-wide fallback as safe as
    // the normal recovery path; ambiguity still refuses rather than guessing.
    const accountCandidates = (await accountWideCodexSessions(account.config_dir)).filter(
      (candidate) => !context.excludeRefs?.has(candidate.id),
    );
    return rolloutBornFor(accountCandidates, recoveryCreatedAt)?.id ?? null;
  },

  async sessionRefMatches(ref, context, account) {
    const createdAt = context.nativeCreatedAt ?? context.createdAt;
    const indexed = (await codexSessionsFor(account.config_dir, context.worktreePath)).filter(
      (candidate) => !context.excludeRefs?.has(candidate.id),
    );
    const indexedMatch = rolloutBornFor(indexed, createdAt);
    if (indexedMatch !== undefined) return indexedMatch.id === ref;
    const rolloutMatch =
      rolloutBornFor(
        (await codexSessionsFor(account.config_dir, context.worktreePath, true)).filter(
          (candidate) => !context.excludeRefs?.has(candidate.id),
        ),
        createdAt,
      )?.id ?? null;
    if (rolloutMatch !== null) return rolloutMatch === ref;

    // Compatibility for the v0.0.56 lifecycle-bridge regression: app-server
    // inherited the daemon cwd, so an exact lifecycle UUID could be recorded
    // under `~` rather than this Puddle worktree. Keep the same ambiguity guard
    // as ordinary recovery, but search the account-wide top-level index when
    // the cwd-scoped lookup has no candidate. This cannot guess between two
    // concurrent launches inside the 15 s uniqueness window.
    const accountCandidates = await accountWideCodexSessions(account.config_dir);
    return (
      rolloutBornFor(
        accountCandidates.filter((candidate) => !context.excludeRefs?.has(candidate.id)),
        createdAt,
      )?.id === ref
    );
  },

  async hasConversation(ref, account) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const indexed = codexThread(account.config_dir, ref);
    if (indexed !== null) {
      try {
        await stat(indexed.rolloutPath);
        return true;
      } catch {
        // A stale path falls through to the compatibility index.
      }
    }
    return (await rolloutForRef(account.config_dir, ref)) !== null;
  },

  sessionTitle(ref, account) {
    return threadTitle(account.config_dir, ref);
  },

  async notificationOutput(ref, account) {
    const path =
      codexThread(account.config_dir, ref)?.rolloutPath ??
      cachedRolloutPath(account.config_dir, ref);
    if (!path) return null;
    return lastJsonlOutput(path, (record) => {
      const payload = record.payload as
        | {
            type?: string;
            message?: string;
            role?: string;
            channel?: string;
            content?: { type?: string; text?: string }[];
          }
        | undefined;
      if (record.type === 'event_msg' && payload?.type === 'user_message') return null;
      if (record.type === 'response_item' && payload?.type === 'message' && payload.role === 'user')
        return null;
      if (
        record.type === 'event_msg' &&
        payload?.type === 'agent_message' &&
        typeof payload.message === 'string'
      )
        return payload.message;
      if (
        record.type === 'response_item' &&
        payload?.type === 'message' &&
        payload.role === 'assistant' &&
        payload.channel !== 'analysis'
      ) {
        const text = payload.content
          ?.filter((part) => part.type === 'output_text' && typeof part.text === 'string')
          .map((part) => part.text)
          .join('\n');
        if (text) return text;
      }
      return undefined;
    });
  },

  sessionActivityAt(ref, account) {
    // The three-second computed-status path must never enumerate the account's
    // rollout tree. Codex's id index supplies the exact path in one keyed row.
    const path =
      codexThread(account.config_dir, ref)?.rolloutPath ??
      cachedRolloutPath(account.config_dir, ref);
    if (path === null) return null;
    try {
      return statSync(path).mtime;
    } catch {
      return null;
    }
  },

  async exportTranscript(ref, account) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const indexed = codexThread(account.config_dir, ref);
    if (indexed !== null) return renderRollout(indexed.rolloutPath);
    const rollout = await rolloutForRef(account.config_dir, ref);
    if (rollout === null) return '';
    return renderRollout(rollout.path);
  },

  conversationDiscovery: {
    watchRoots: (account) => [account.config_dir],
    discover: async (account) => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      const indexed = codexThreadIndex(account.config_dir);
      const rollouts = await allRollouts(account.config_dir);
      const parentById = new Map(
        rollouts.map((meta) => [meta.id, meta.forkedFromId ?? meta.parentThreadId]),
      );
      // The current state DB can omit an older rollout until Codex opens it
      // through /resume. Always merge top-level rollout metadata instead of
      // treating an available DB as exhaustive, or the catalogue marks a real
      // Puddle conversation missing and hides its Resume action.
      const indexedIds = new Set(indexed.threads.map((thread) => thread.id));
      const rows = [
        ...indexed.threads,
        ...rollouts
          .filter((meta) => meta.parentThreadId === null && !indexedIds.has(meta.id))
          .map((meta) => ({
            id: meta.id,
            cwd: meta.cwd,
            createdAt: meta.createdAt,
            rolloutPath: cachedRolloutPath(account.config_dir, meta.id) ?? '',
            title: null,
          })),
      ];
      const conversations: NativeConversation[] = [];
      // Keep complete discovery, but do not block the daemon on one synchronous
      // stat per historical transcript or enqueue an unbounded filesystem burst.
      for (let offset = 0; offset < rows.length; offset += 32) {
        const batch = await Promise.all(
          rows
            .slice(offset, offset + 32)
            .map(async (thread): Promise<NativeConversation | null> => {
              let stats;
              try {
                stats = await stat(thread.rolloutPath);
              } catch (error) {
                // thread/start can allocate an id and index row before Codex
                // materialises a rollout. That is not yet saved history.
                if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
                throw error;
              }
              return {
                ref: thread.id,
                cwd: thread.cwd,
                title: thread.title,
                // An unavailable header cannot clear an exact parent observed by the live bridge.
                ...(parentById.has(thread.id) ? { parentRef: parentById.get(thread.id) } : {}),
                createdAt:
                  thread.createdAt === null ? null : new Date(thread.createdAt).toISOString(),
                updatedAt: stats.mtime.toISOString(),
                lastPromptAt: await rolloutLastPrompt(thread.rolloutPath, stats),
              };
            }),
        );
        for (const conversation of batch) if (conversation) conversations.push(conversation);
      }
      return conversations;
    },
  },

  prepareLifecycleLaunch: prepareCodexLaunch,

  /**
   * Verified against a live 0.146.0 PTY (2026-08-03): a screen redraw places
   * the `›` composer before the `<model> · <directory>` footer in the stripped
   * stream; the previously guessed "? for shortcuts" string never appears.
   * Native app-server turns drive status when available (lifecycle.ts);
   * these patterns remain the fallback and support manually launched terminals.
   */
  statusPatterns: {
    screen: {
      // The composer stays visible during a turn, so a live spinner wins regardless of order.
      waitingInput: [/^›[^\n]*\n(?:[^\n]*\n){0,3}\s*[^\n]+ · [^\n]+/m],
      busy: [/^\s*[•◦]\s*[^\n]*esc to interrupt[^\n]*$/m],
    },
    waitingInput: [/›[^›\r\n]{0,1000}\s·\s/],
    busy: [/to interrupt/i],
    // The workspace spend cap is a limit too (peer agents X4, 0.177.4).
    limitReached: [/you've (hit|reached) your usage limit/i, CODEX_SPEND_CAP],
  },
};

/** Codex state-index rows first, with one explicit rollout fallback when needed. */
async function codexSessionsFor(
  configDir: string,
  worktreePath: string,
  includeFallback = false,
): Promise<Array<{ id: string; cwd: string; createdAt: number | null }>> {
  // `launchAndCapture` starts in a promise microtask; yielding a real event-loop
  // turn here lets the HTTP create response flush before even the SQLite probe.
  await new Promise<void>((resolve) => setImmediate(resolve));
  const indexed = codexThreadIndex(configDir, worktreePath);
  if (indexed.available && !includeFallback) return indexed.threads;
  const seen = new Set(indexed.threads.map((thread) => thread.id));
  return [
    ...indexed.threads,
    ...(await rolloutsFor(configDir, worktreePath)).filter((rollout) => !seen.has(rollout.id)),
  ];
}

/**
 * Every top-level thread known anywhere in the account. Merge rather than pick
 * the state DB OR rollouts: Codex can leave an older rollout out of its current
 * state index until the user opens it through the native /resume picker.
 */
async function accountWideCodexSessions(
  configDir: string,
): Promise<Array<{ id: string; cwd: string; createdAt: number | null }>> {
  const indexed = codexThreadIndex(configDir).threads;
  const rollouts = (await allRollouts(configDir)).filter((meta) => meta.parentThreadId === null);
  const byId = new Map(
    rollouts.map((rollout) => [
      rollout.id,
      { id: rollout.id, cwd: rollout.cwd, createdAt: rollout.createdAt },
    ]),
  );
  for (const thread of indexed) {
    const rollout = byId.get(thread.id);
    byId.set(thread.id, {
      id: thread.id,
      cwd: thread.cwd,
      createdAt: thread.createdAt ?? rollout?.createdAt ?? null,
    });
  }
  return [...byId.values()];
}

/** Closest rollout born just after the puddle session row. */
function rolloutBornFor<T extends { createdAt: number | null }>(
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
