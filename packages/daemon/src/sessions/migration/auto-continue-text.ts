import type { MigrationPreflight } from '@puddle/shared';
import type { ContinueTargetSelection } from './target.js';

/**
 * The wording of automatic continue's refusals (SPEC §5, "Auto-continue"),
 * shared by the first decision on a limit and the second one at its reset
 * (K13). Each is fixed text: none holds a path or command output.
 */

export function blocked(preflight: MigrationPreflight): string {
  // This daemon never answers it since Windows got its table. The enum keeps it for older hosts.
  if (preflight.reason === 'unsupported_platform')
    return 'Puddle cannot list background processes on this platform, so it does not switch by itself.';
  if (preflight.reason !== null)
    return 'Puddle could not check for background processes, so it did not switch.';
  if (preflight.busy) return 'A turn is still in progress.';
  const count =
    (preflight.processes ?? []).filter((entry) => entry.kind === 'process').length +
    preflight.omitted;
  return `${count} background ${count === 1 ? 'command is' : 'commands are'} still running. Switching would end ${count === 1 ? 'it' : 'them'}.`;
}

/** `model` names the family whose windows counted (K19), absent when every window did. */
export function noTarget(reason: ContinueTargetSelection['reason'], model?: string): string {
  const capacity = model ? `capacity left for ${model}` : 'capacity left';
  switch (reason) {
    case 'not_installed':
      return 'The agent is not installed on this host.';
    case 'no_candidates':
      return 'The profile has no other account of this agent.';
    case 'no_unattended':
      return `This session runs without permission prompts, and no other account that does is signed in with ${capacity}.`;
    case 'no_trusted':
      return 'Every other account would ask whether to trust this folder, and nobody is there to answer.';
    case 'no_trusted_capacity':
      return `No other account is signed in with ${capacity} and already trusts this folder, and nobody is there to answer its question.`;
    default:
      return `No other account is signed in with ${capacity}.`;
  }
}

export const INVALID_TEMPLATE =
  'The continue message starts with "-", which the agent could read as an option. Change it in Settings, Sessions.';
export const UNCHECKED = 'Puddle could not check for background processes, so it did not switch.';
export const GUARD_INTERVAL =
  'This session already moved to another account in the last 30 minutes.';
export const guardDaily = (count: number) => `This session already moved ${count} times today.`;
/** The second decision could not read the session's owner in time after the reset (K13). */
export const LATE =
  'Puddle could not check the session after the reset, so it did not continue it.';

/** Why a stored second decision was withdrawn without acting (K13 review). */
export type WithdrawnReason =
  'input' | 'event' | 'conversation' | 'disabled' | 'changed' | 'unreadable' | 'shutdown';

/** The title of the notice that takes back a promised retry (K13 review). */
export const WITHDRAWN_TITLE = 'Auto-continue will not continue the session';

/** What takes back "Puddle will try again after the reset", by why it was withdrawn. */
export function withdrawn(reason: WithdrawnReason): string {
  switch (reason) {
    case 'disabled':
      return 'Automatic continue was turned off, so Puddle will not continue the session after the reset.';
    case 'changed':
      return 'The session changed after its limit, so Puddle will not continue it after the reset.';
    case 'unreadable':
      return 'Puddle could not read the session after the reset, so it will not continue it.';
    case 'shutdown':
      return 'Puddle was shut down, so it will not continue the session after the reset.';
    default:
      return 'The session was used after its limit, so Puddle will not continue it after the reset.';
  }
}

/** A failed move or continue, from its error. ApiError messages are fixed text. */
export const REVIEW_CHANGED_MOVE =
  'Something started running before the switch, so nothing was stopped.';
export const REVIEW_CHANGED_CONTINUE =
  'Something started running before Puddle continued the session, so nothing was stopped.';
