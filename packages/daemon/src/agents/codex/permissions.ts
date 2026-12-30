import type { Account } from '@puddle/shared';
import type { CliVersion } from '../version-cache.js';
import { cliVersion, versionAtLeast } from '../lifecycle-version.js';
import type { JsonRpcMessage } from './lifecycle/observations.js';

/**
 * The thread permissions Puddle shows, set and checked through Codex's own
 * app-server (K25). Every fact here was read in openai/codex source:
 *
 * - From rust-v0.154.0 a remote TUI (`--remote`, ThreadParamsMode::Remote)
 *   refuses a resume or fork that carries an explicit permission override
 *   ("Permission overrides are not supported when resuming a remote task",
 *   tui/src/app/startup.rs, the Resume and Fork arms, and lib.rs for
 *   `--approve-for-me`), and strips approval, reviewer, sandbox and named
 *   permissions from its own thread/resume (app_server_session.rs
 *   `thread_resume_params_from_config`), so the app-server restores the
 *   permissions the thread saved. Read at 0.154.0 and 0.177.4. Absent at
 *   0.147.0 and 0.153.4, where thread/resume always carried the resolved
 *   `approval_policy` and `sandbox` from the TUI's config, so a resume without
 *   the bypass flag ran with the account's settings.
 * - The same in-TUI resume picker is refused while the TUI holds an explicit
 *   override (app/config_persistence.rs `reject_remote_resume_permission_override`),
 *   so on 0.154+ no remote launch carries one, a fresh one included.
 * - What counts as an override is `has_explicit_resume_permission_override`
 *   (config_persistence.rs) over `ResumePermissions::from_overrides`
 *   (resume_permissions.rs): approval policy, approvals reviewer, sandbox mode,
 *   permission profile, default permissions, extra writable roots, and the
 *   session-flag (`-c`) keys `approval_policy`, `approvals_reviewer`,
 *   `default_permissions`, `sandbox_mode`, `sandbox_workspace_write`,
 *   `permissions` and `network`. Their flags (utils/cli shared_options.rs and
 *   tui/src/cli.rs at 0.177.4): `--dangerously-bypass-approvals-and-sandbox`
 *   (alias `--yolo`), `--approve-for-me` (alias `--not-so-yolo`), `-s/--sandbox`,
 *   `-a/--ask-for-approval` and `--add-dir`. `-C/--cd` is allowed remotely.
 *   `-p/--profile` layers a file Puddle never names, so it is left alone.
 * - The exact mechanism: ThreadStartParams, ThreadResumeParams and
 *   ThreadForkParams carry `approvalPolicy` (AskForApproval, kebab-case,
 *   `never`) and `sandbox` (SandboxMode, `danger-full-access`), and the
 *   experimental `permissions` profile, which "cannot be combined with
 *   `sandbox`" (app-server-protocol v2/thread.rs, the same fields at 0.154.0).
 *   On a resume or fork the app-server applies explicit values over the saved
 *   ones (app-server thread_processor.rs `thread_resume_inner`,
 *   `apply_persisted_permission_profile`, `thread_fork_inner`). A resume of a
 *   thread already loaded keeps its settings and only logs the difference
 *   (`collect_resume_override_mismatches`), and a prediction fork refuses any
 *   override, so every reply is checked against what Puddle shows. The reply
 *   carries `approvalPolicy` and `sandbox` (SandboxPolicy tagged `type`:
 *   `dangerFullAccess`, `externalSandbox`, `workspaceWrite`, `readOnly`), and
 *   the TUI adopts them for its later turns (chatwidget/session_flow.rs).
 * - No request returns the account's own default for an existing thread:
 *   `config/read` returns configured layers only, and the default itself is
 *   resolved from trust, platform and requirements (core config). A resume
 *   that would turn skip-permissions off is therefore refused on 0.154+.
 */
export const CODEX_REMOTE_PERMISSIONS = [0, 154, 0] as const;

/** The permissions a confirmed thread must have: the skip state, or prompts. */
export type CodexThreadPermissions = 'full-access' | 'prompts';

const REFUSED_FLAGS = new Set([
  '--dangerously-bypass-approvals-and-sandbox',
  '--yolo',
  '--approve-for-me',
  '--not-so-yolo',
]);
const REFUSED_VALUE_OPTIONS = new Set(['--sandbox', '-s', '--ask-for-approval', '-a', '--add-dir']);
const CONFIG_OPTIONS = new Set(['-c', '--config']);
const REFUSED_CONFIG_KEYS = [
  'approval_policy',
  'approvals_reviewer',
  'default_permissions',
  'sandbox_mode',
  'sandbox_workspace_write',
  'permissions',
  'network',
];
/** Other options that take a value (shared_options.rs, tui/src/cli.rs), skipped whole. */
const VALUE_OPTIONS = new Set([
  '-m',
  '--model',
  '-p',
  '--profile',
  '-C',
  '--cd',
  '--local-provider',
  '--remote',
  '--remote-auth-token-env',
]);

/** A `-c` key without quoting or spaces: `"sandbox_mode" ` → `sandbox_mode`. */
export function configKey(assignment: string): string {
  const equals = assignment.indexOf('=');
  return (equals < 0 ? assignment : assignment.slice(0, equals)).replace(/["'\s]/g, '');
}

function refusedConfig(assignment: string): boolean {
  const key = configKey(assignment);
  return REFUSED_CONFIG_KEYS.some((refused) => key === refused || key.startsWith(refused + '.'));
}

/** `--name=value`, `-xvalue` or `-x=value`: the option name, or null for a plain token. */
function attachedName(token: string, names: ReadonlySet<string>): string | null {
  const equals = token.indexOf('=');
  if (token.startsWith('--') && equals > 0 && names.has(token.slice(0, equals))) {
    return token.slice(0, equals);
  }
  if (/^-[A-Za-z]./.test(token) && names.has(token.slice(0, 2))) return token.slice(0, 2);
  return null;
}

function attachedValue(token: string, name: string): string {
  const rest = token.slice(name.length);
  return rest.startsWith('=') ? rest.slice(1) : rest;
}

/**
 * `args` for a remote Codex 0.154+ TUI without any option the refusal counts.
 * Every other token, and everything after `--`, is kept in its order.
 */
export function withoutRemotePermissionArgs(args: readonly string[]): string[] {
  const kept: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const token = args[index]!;
    if (token === '--') {
      kept.push(...args.slice(index));
      break;
    }
    if (REFUSED_FLAGS.has(token)) continue;
    if (REFUSED_VALUE_OPTIONS.has(token)) {
      index++;
      continue;
    }
    if (attachedName(token, REFUSED_VALUE_OPTIONS) !== null) continue;
    if (CONFIG_OPTIONS.has(token)) {
      const value = args[index + 1];
      index++;
      if (value !== undefined && !refusedConfig(value)) kept.push(token, value);
      continue;
    }
    const config = attachedName(token, CONFIG_OPTIONS);
    if (config !== null) {
      if (!refusedConfig(attachedValue(token, config))) kept.push(token);
      continue;
    }
    kept.push(token);
    if (VALUE_OPTIONS.has(token) && index + 1 < args.length) kept.push(args[++index]!);
  }
  return kept;
}

const THREAD_METHODS = new Set(['thread/start', 'thread/resume', 'thread/fork']);

function predictionFork(message: JsonRpcMessage): boolean {
  return (
    message.method === 'thread/fork' &&
    message.params?.['experimentalPredictionMode'] !== undefined &&
    message.params['experimentalPredictionMode'] !== null
  );
}

/**
 * What a reply to `message` must confirm: Full Access with approvals never for
 * every thread a skip session opens, and prompts for a thread a skip-off
 * session resumes or forks (a new thread takes the account's own default).
 * Null when nothing is checked.
 */
export function expectedThreadPermissions(
  message: JsonRpcMessage,
  skip: boolean,
): CodexThreadPermissions | null {
  if (message.id === undefined || !THREAD_METHODS.has(message.method ?? '')) return null;
  if (predictionFork(message)) return null;
  if (skip) return 'full-access';
  return message.method === 'thread/start' ? null : 'prompts';
}

/**
 * `message` with Full Access and approvals never for a skip session, or null
 * when it is left as the TUI sent it.
 */
export function withThreadPermissions(
  message: JsonRpcMessage,
  skip: boolean,
): JsonRpcMessage | null {
  if (!skip || expectedThreadPermissions(message, skip) === null) return null;
  const params: Record<string, unknown> = { ...(message.params ?? {}) };
  delete params['permissions'];
  params['approvalPolicy'] = 'never';
  params['sandbox'] = 'danger-full-access';
  return { ...message, params };
}

function fullAccessSandbox(sandbox: unknown): boolean {
  const type =
    sandbox !== null && typeof sandbox === 'object'
      ? (sandbox as Record<string, unknown>)['type']
      : undefined;
  return type === 'dangerFullAccess' || type === 'externalSandbox';
}

const FULL_ACCESS_REFUSAL =
  'Codex did not confirm Full Access with approvals never for this conversation, ' +
  'which is what this session shows, so Puddle did not open it. ' +
  'Resume the session again, or start a new one.';

/**
 * A session's skip-permissions is fixed when it is created (no route turns it
 * on later), so this never suggests widening the profile gate or the account
 * opt-in: that could not make this session open the conversation (K25 review).
 * A skip-on session's own /resume sets Full Access on the request, and a
 * native switch carries that session's skip-permissions to the placement.
 */
const PROMPTS_REFUSAL =
  'Codex keeps this conversation running without permission prompts (approvals never or Full Access), ' +
  'and this session has skip-permissions off. Puddle cannot open it with the prompts back on, ' +
  'so it did not open it. To continue it, open it with /resume inside a session that has ' +
  'skip-permissions on, or directly in Codex.';

/**
 * Why a confirmed thread contradicts the permissions Puddle shows, or null
 * when it matches. An error reply confirms nothing and is left alone.
 */
export function threadPermissionRefusal(
  message: JsonRpcMessage,
  expected: CodexThreadPermissions,
): string | null {
  if (message.error !== undefined || !message.result) return null;
  const approval = message.result['approvalPolicy'];
  const fullAccess = fullAccessSandbox(message.result['sandbox']);
  if (expected === 'full-access') {
    return approval === 'never' && fullAccess ? null : FULL_ACCESS_REFUSAL;
  }
  return approval === 'never' || fullAccess ? PROMPTS_REFUSAL : null;
}

/**
 * Why a resume that would turn skip-permissions off is refused for this Codex,
 * or null when Codex resumes with the account's own settings (before 0.154.0).
 */
export function codexDowngradeRefusal(version: CliVersion | null): string | null {
  if (version === null) {
    return (
      'Puddle could not read the Codex version, so it cannot tell whether Codex would keep running ' +
      'this conversation without permission prompts. It did not resume it with skip-permissions off.'
    );
  }
  if (!versionAtLeast(version, CODEX_REMOTE_PERMISSIONS)) return null;
  return (
    'Codex resumes a conversation with the permissions it saved, and this one ran without ' +
    'permission prompts. Codex offers Puddle no way to set it back to the account’s default, ' +
    'so Puddle did not resume it with skip-permissions off. Allow skip-permissions for this ' +
    'account and profile again to resume it, or start a new session.'
  );
}

/**
 * `codexDowngradeRefusal` for the installed Codex, read through the adapter's
 * cached version probe. `env` reaches the probe, for a test's fake CLI.
 */
export async function codexPromptsRestoreRefusal(
  account: Pick<Account, 'config_dir'>,
  env: Record<string, string> = {},
): Promise<string | null> {
  return codexDowngradeRefusal(
    await cliVersion('codex', ['--version'], { ...env, CODEX_HOME: account.config_dir }),
  );
}

/**
 * The user's command flags (upstream's application 28.37) as a remote launch
 * keeps them: `withoutRemotePermissionArgs` for 0.154+, which they lead in the
 * terminal's arguments. The fork viewer replays this many before `resume`.
 */
export function remoteCommandArgs(args: readonly string[] | undefined, remote: boolean): string[] {
  return remote ? withoutRemotePermissionArgs(args ?? []) : [...(args ?? [])];
}

/**
 * Why `args` cannot be stored as Codex command flags beside upstream's shared
 * list: an option a remote resume or fork refuses on 0.154+ (above), which a
 * remote launch would leave out, so the flag would never apply.
 */
export function codexCommandFlagIssue(args: readonly string[]): string | undefined {
  return withoutRemotePermissionArgs(args).length === args.length
    ? undefined
    : 'Puddle manages this Codex permission option, which a remote resume refuses.';
}
