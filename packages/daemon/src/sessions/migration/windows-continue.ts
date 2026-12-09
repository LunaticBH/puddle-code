import {
  quoteCmdArgument,
  resolveSpawn,
  UnsafeCmdArgumentError,
  type Environment,
} from '@puddle/shared/node/platform';
import type { AgentAdapter } from '../../agents/adapter.js';
import { ApiError } from '../../http/errors.js';
import {
  planPtySpawn,
  WINDOWS_COMMAND_LINE_LIMIT,
  WindowsCommandLineTooLongError,
} from '../../pty/pty-spawn.js';
import { WINDOWS_PROMPT_BUDGET, windowsPromptOverflow } from '../windows-prompt.js';

/**
 * The continue message against a Windows launch (SPEC §5, "Auto-continue").
 * The message becomes the resumed agent's last command-line argument. An agent
 * that resolves to a batch file Puddle cannot unwrap starts through cmd.exe,
 * which cannot carry `%`, `!`, a quote or a control character
 * (`windows-spawn.ts`). Every check here reads files only, never starts a
 * process, and runs before anything is stopped or saved. POSIX hosts never
 * call it: they start the agent without cmd.exe or this cap.
 */

const SINGLE_LINE = 'On a Windows host the continue message must be a single line.';

/**
 * Whether `binary`, resolved as the launch resolves it on a Windows host,
 * starts through cmd.exe: a batch file that is not an npm-style shim. A batch
 * file whose own path cmd.exe cannot carry counts too, since its launch would
 * be refused there.
 */
export function startsThroughCmd(binary: string, env: Environment): boolean {
  try {
    return resolveSpawn(binary, [], { platform: 'win32', env }).windowsVerbatimArguments === true;
  } catch (error) {
    if (error instanceof UnsafeCmdArgumentError) return true;
    throw error;
  }
}

/**
 * Why a Windows host would refuse `prompt` as the continue message, or null.
 * A line break is refused whatever starts the agent. `%`, `!`, a quote and
 * other control characters only when it starts through cmd.exe. A blank
 * message sends nothing and is never refused.
 */
export function windowsContinueRefusal(
  prompt: string,
  agent: { displayName: string; throughCmd: boolean },
): string | null {
  if (prompt.trim() === '') return null;
  if (/[\r\n]/.test(prompt)) return SINGLE_LINE;
  if (agent.throughCmd) {
    const reason = cmdRefusal(prompt);
    if (reason !== null) return throughCmdRefusal(agent.displayName, reason);
  }
  const overflow = windowsPromptOverflow(prompt);
  if (overflow > 0)
    return (
      `On a Windows host the continue message must fit in ` +
      `${WINDOWS_PROMPT_BUDGET.toLocaleString('en-GB')} characters. ` +
      `Shorten it by ${overflow.toLocaleString('en-GB')}.`
    );
  return null;
}

/** `windowsContinueRefusal` for `adapter`, resolved on this host's `env`. */
export function agentContinueRefusal(
  prompt: string,
  adapter: Pick<AgentAdapter, 'displayName' | 'binary'>,
  env: Environment,
): string | null {
  if (prompt.trim() === '') return null;
  return windowsContinueRefusal(prompt, {
    displayName: adapter.displayName,
    throughCmd: startsThroughCmd(adapter.binary, env),
  });
}

/**
 * The profile's continue message against every agent a session can switch
 * accounts with on this Windows host: the first refusal, or null.
 */
export function templateRefusal(
  prompt: string,
  adapters: readonly AgentAdapter[],
  env: Environment,
): string | null {
  const switching = adapters.filter(
    (adapter) =>
      adapter.capabilities.resume && Boolean(adapter.conversationShare || adapter.migrateSession),
  );
  for (const adapter of switching) {
    const refusal = agentContinueRefusal(prompt, adapter, env);
    if (refusal !== null) return refusal;
  }
  return windowsContinueRefusal(prompt, { displayName: '', throughCmd: false });
}

/**
 * Plans the resumed agent's launch as the PTY would on a Windows host
 * (`planPtySpawn`: binary resolution, shim unwrapping, cmd.exe quoting and the
 * whole command line's length) and turns what it would refuse into an answer
 * given before anything stops. A refusal of the continue message is a 400 the
 * owner can fix in Settings. Any other refusal is a switch this host cannot do.
 */
export function assertWindowsResumeLaunch(launch: {
  displayName: string;
  binary: string;
  args: readonly string[];
  /** The variables the launch adds over `base`, which decide where the binary is found. */
  overrides: Record<string, string>;
  base: Environment;
  /** The continue message, when the launch sends one: one of `args`. */
  prompt?: string;
}): void {
  const { displayName, binary, args, prompt } = launch;
  if (prompt !== undefined && /[\r\n]/.test(prompt))
    throw ApiError.badRequest('invalid_continue_prompt', SINGLE_LINE);
  try {
    planPtySpawn(binary, args, launch.overrides, { platform: 'win32', base: launch.base });
  } catch (error) {
    if (error instanceof UnsafeCmdArgumentError) {
      if (prompt !== undefined && error.position !== 'file' && args[error.position] === prompt)
        throw ApiError.badRequest(
          'invalid_continue_prompt',
          throughCmdRefusal(displayName, error.reason),
        );
      throw ApiError.conflict(
        'migration_unsupported',
        `${displayName} starts through cmd.exe on this host, which cannot carry this ` +
          `session's launch, so nothing was stopped.`,
      );
    }
    if (error instanceof WindowsCommandLineTooLongError) {
      const limit = (WINDOWS_COMMAND_LINE_LIMIT - 1).toLocaleString('en-GB');
      const length = error.length.toLocaleString('en-GB');
      if (prompt !== undefined)
        throw ApiError.badRequest(
          'prompt_too_long',
          `On a Windows host the resumed agent's command line would be ${length} characters ` +
            `long with the continue message, and Windows allows at most ${limit}. ` +
            `Shorten the continue message.`,
        );
      throw ApiError.conflict(
        'migration_unsupported',
        `On a Windows host the resumed agent's command line would be ${length} characters ` +
          `long, and Windows allows at most ${limit}, so nothing was stopped.`,
      );
    }
    throw error;
  }
}

function cmdRefusal(text: string): string | null {
  try {
    quoteCmdArgument(text);
    return null;
  } catch (error) {
    if (error instanceof UnsafeCmdArgumentError) return error.reason;
    throw error;
  }
}

function throughCmdRefusal(displayName: string, reason: string): string {
  return `${displayName} starts through cmd.exe on this host, so the continue message cannot contain ${reason}.`;
}
