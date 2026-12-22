/**
 * The provider-neutral texts an exact turn ends with (peer agents X38, D31).
 * The shared interactive and headless controls and the runtime's turn store
 * finish a turn with these, and a retained result carries them as its
 * `error`. A peer ask reads its reason from them by exact equality
 * (`peers/failure-reason.ts`), so no text of a child or its provider reaches
 * a caller.
 *
 * Never change a value: an older pinned owner still writes the text it was
 * built with, and the daemon reads that result. A text of one provider lives
 * in that agent's folder and reaches a reason through its adapter's
 * `turnFailureReasons`.
 */
export const TURN_ERRORS = Object.freeze({
  /** The native conversation changed under a running turn (interactive control, turn store). */
  conversationChanged: 'Agent changed its native conversation',
  /** The headless CLI reported another conversation than the one it resumed. */
  conversationChangedUnexpectedly: 'Agent changed its native conversation unexpectedly',
  /** The agent ended its native conversation during the turn (turn store). */
  conversationEnded: 'Agent ended its native conversation',
  /** Free human input to the agent terminal ended the turn (`humanAgentInput`). */
  humanInput: 'Human input interrupted the automated turn',
  /** Another prompt started a native turn in place of the automated one. */
  promptReplaced: 'Another prompt replaced the automated turn',
  /** A native turn failed with no error text of its own. */
  turnFailed: 'Agent turn failed',
  /** A native completion carried no reply. */
  noReply: 'Native completion did not include a reply',
  /** The interactive control was busy, held a draft or was not ready. */
  interactiveNotReady: 'Agent is busy, has a draft, or is not ready',
  /** The headless control, or a provider control, was busy or not ready. */
  notReady: 'Agent is busy or not ready',
  /** An interactive prompt held a terminal control character. */
  controlCharacters: 'Interactive prompts cannot contain terminal control characters',
  /** The turn was cancelled through its abort signal. */
  cancelled: 'Automated turn cancelled',
  /** A headless turn was cancelled. */
  headlessCancelled: 'Headless turn cancelled',
  /** The native agent did not acknowledge the written prompt in time. */
  notAcknowledged: 'Native agent did not acknowledge the prompt; inspect its terminal',
  /** The agent's terminal closed under the turn. */
  terminalClosed: 'Agent terminal closed',
  /** The headless CLI named a conversation identity over its bound. */
  identityTooLong: 'Native conversation identity exceeds 200 characters',
  /** A reply over the 256 KiB reply bound. */
  replyTooLarge: 'Agent reply exceeds 256 KiB',
  /** One headless output event over its bound. */
  eventTooLarge: 'Agent event exceeds 1 MiB',
  /** The headless driver could not take the command. */
  sendCapacity: 'Agent command send capacity exhausted; no turn was dispatched',
  /** A reply the turn store could not keep. */
  resultTooLarge: 'Provider result exceeds its byte limit',
  /** A control that failed with something other than an error. */
  providerFailed: 'Provider turn failed',
  /** The runtime's agent exited before the turn ended (`RuntimeHost`). */
  runtimeExited: 'Agent runtime exited before its turn completed',
} as const);

/**
 * The head of a failed native turn's text, followed by its status and maybe
 * provider text. Only this head is ever read.
 */
export const AGENT_TURN_PREFIX = 'Agent turn ';

/**
 * The head of a headless turn whose CLI exited without a successful result,
 * followed by its standard error, which is provider text and never read.
 */
export const AGENT_EXITED_PREFIX = 'Agent exited without a successful result';
