import type { LifecycleLaunchContext, LifecycleLaunchResource } from '../adapter.js';
import { prepareHeadless } from '../headless/control.js';
import { record, type HeadlessDriver, type JsonRecord, type TurnEvent } from '../headless/codec.js';
import { AgentLaunchError } from '../launch-error.js';
import { versionAtLeast } from '../lifecycle-version.js';
import { antigravityAccountEnv } from './account-env.js';
import { isAntigravityConversationId } from './conversations.js';
import { antigravityChoiceArgs, supportedAntigravity } from './launch.js';

/**
 * Antigravity's headless turns (K24): one `agy -p <prompt> --output-format
 * stream-json` per ask, resuming the exact conversation with
 * `--conversation <id>`. Read in Google's headless docs (2026-12-13) and in
 * `agy --help` on 1.5.30. No headless turn has run against a signed-in agy.
 *
 * - **Prompt**: the value of `-p`, the last argument. The docs name no other
 *   way to pass one with `-p` (stdin carries prompts only with
 *   `--input-format stream-json`, untried with `--conversation`), so a prompt
 *   the command line cannot carry is refused before anything runs.
 *   `--disable-slash-commands` keeps a prompt that starts with `/` a prompt.
 * - **Choices**: the stored model and effort, and the skip gate's flag, as an
 *   interactive launch passes them. `--mode` is never passed (launch.ts).
 *   `--print-timeout` is left at its default, 0, which waits for the turn.
 * - **Output**: NDJSON events `init` (`conversation_id`), `step_update`
 *   (`step_update.conversation_id`, `step_type`, `text_delta`) and `result`
 *   (`result.conversation_id`, `status`, `response`, `error`,
 *   `structured_output`). Only a `result` whose status is `SUCCESS` completes
 *   a turn, and the shared control also needs exit 0. The conversation is
 *   bound from `init`, the exact id of this run. A step of another
 *   conversation (a subagent's) is never shown. Line, event and reply sizes
 *   are bounded by the shared control (agents/headless/control.ts).
 * - **Not seen**: a tool that needs approval is soft-denied and the run still
 *   exits 0 (docs). Its notice goes only to stderr, so such a turn completes.
 */
export function antigravityDriver(
  context: LifecycleLaunchContext,
  platform: NodeJS.Platform = process.platform,
): HeadlessDriver {
  return {
    binary: 'agy',
    env: antigravityAccountEnv(context.account),
    command: (ref, prompt, schema) => {
      const args = [
        ...(context.opts.commandArgs ?? []),
        '--output-format',
        'stream-json',
        '--disable-slash-commands',
        ...(ref ? ['--conversation', ref] : []),
        ...antigravityChoiceArgs(context.opts),
        ...(schema ? ['--json-schema', JSON.stringify(schema)] : []),
        '-p',
        prompt,
      ];
      checkCommandLine(args, platform);
      return { args, stdin: '' };
    },
    decoder: () => {
      let conversation: string | undefined;
      return (event): TurnEvent => {
        if (event['event'] === 'init') {
          if (!isAntigravityConversationId(event['conversation_id']))
            return { error: 'Antigravity started without a conversation id Puddle accepts' };
          conversation = event['conversation_id'];
          return { ref: conversation };
        }
        if (event['event'] === 'step_update') {
          const step = record(event['step_update']);
          if (conversation === undefined || step['conversation_id'] !== conversation) return {};
          return step['step_type'] === 'agent_response' && typeof step['text_delta'] === 'string'
            ? { text: step['text_delta'] }
            : {};
        }
        if (event['event'] === 'result') return decodeResult(record(event['result']));
        return {};
      };
    },
  };
}

function decodeResult(result: JsonRecord): TurnEvent {
  const status = result['status'];
  if (status !== 'SUCCESS') {
    const ended =
      typeof status === 'string'
        ? `Antigravity ended the turn with status ${status}`
        : 'Antigravity ended the turn with no status';
    const error = typeof result['error'] === 'string' && result['error'] ? result['error'] : '';
    return { error: bounded(error ? `${ended}: ${error}` : ended) };
  }
  const ref = result['conversation_id'];
  if (!isAntigravityConversationId(ref))
    return { error: 'Antigravity’s result has no conversation id Puddle accepts' };
  if (result['structured_output'] !== undefined)
    return { ref, complete: true, reply: JSON.stringify(result['structured_output']) };
  if (typeof result['response'] !== 'string')
    return { error: 'Antigravity’s result holds no response' };
  return { ref, complete: true, reply: result['response'] };
}

const ERROR_LIMIT = 1000;
const bounded = (text: string) =>
  text.length > ERROR_LIMIT ? `${text.slice(0, ERROR_LIMIT)}…` : text;

/** Linux's limit on one argument is 128 KiB; this keeps well inside it, and inside macOS's total. */
const POSIX_ARGUMENT_BYTES = 100_000;
/**
 * Windows' command line holds 32,767 characters. This leaves room for the
 * path of agy itself. A `.cmd` wrapper in agy's place has cmd's own, lower
 * limit and is refused by agentSpawnSpec when an argument is unsafe for it.
 */
const WINDOWS_ARGUMENT_CHARACTERS = 30_000;

function checkCommandLine(args: string[], platform: NodeJS.Platform): void {
  if (platform === 'win32') {
    const length = args.reduce((total, arg) => total + quotedLength(arg) + 1, 0);
    if (length > WINDOWS_ARGUMENT_CHARACTERS)
      throw new Error(
        `This prompt is too long for Antigravity’s command line on Windows (${length} characters with its flags, at most ${WINDOWS_ARGUMENT_CHARACTERS}). Nothing was sent.`,
      );
    return;
  }
  for (const arg of args) {
    const bytes = Buffer.byteLength(arg);
    if (bytes > POSIX_ARGUMENT_BYTES)
      throw new Error(
        `This prompt is too long for Antigravity’s command line (${bytes} bytes in one argument, at most ${POSIX_ARGUMENT_BYTES}). Nothing was sent.`,
      );
  }
}

/**
 * How long `arg` becomes when Windows quotes it for a program's command line
 * (libuv's `quote_cmd_arg`, which Node's spawn uses): bare when it holds no
 * space, tab or quote, otherwise in quotes, with each quote and each run of
 * backslashes before a quote or the end gaining a backslash per character.
 */
function quotedLength(arg: string): number {
  if (arg === '') return 2;
  if (!/[ \t"]/.test(arg)) return arg.length;
  let length = arg.length + 2;
  let backslashes = 0;
  for (const character of arg) {
    if (character === '\\') {
      backslashes++;
      continue;
    }
    if (character === '"') length += backslashes + 1;
    backslashes = 0;
  }
  return length + backslashes;
}

/**
 * The version whose headless output Puddle reads: the docs were read while
 * 1.5.30 was current, and an older agy may differ.
 */
export const ANTIGRAVITY_HEADLESS_VERSION = [1, 5, 30] as const;

/**
 * Before a headless session's first turn: the account's home exists and agy is
 * new enough, or a launch error says why not. Nothing falls back to another
 * mode.
 */
export async function prepareAntigravityHeadless(
  context: LifecycleLaunchContext,
): Promise<LifecycleLaunchResource> {
  const version = await supportedAntigravity(context);
  if (!versionAtLeast(version, ANTIGRAVITY_HEADLESS_VERSION))
    throw new AgentLaunchError(
      `Antigravity CLI ${version.join('.')} is installed, and headless turns need ${ANTIGRAVITY_HEADLESS_VERSION.join('.')} or newer. Run agy update.`,
    );
  return prepareHeadless(context, antigravityDriver(context));
}
