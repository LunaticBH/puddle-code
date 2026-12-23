import { PROMPT_ANSWER_KEEPS_TURN } from '@puddle/shared';
import type { AgentControl } from '../../agents/adapter.js';
import { TURN_ERRORS } from '../../agents/turn-errors.js';
import { terminalReportsOnly } from '../../pty/terminal-reports.js';
import type { RuntimeTurns } from './turns.js';

/** The owner's agent as input sees it (`RuntimeAgent`). */
export interface AgentInputTarget {
  humanInput(): void;
  control(): AgentControl | null;
}

type Turns = Pick<RuntimeTurns, 'interrupt'>;

/**
 * Free human input to the agent terminal ends an automated turn, a huddle's
 * included: the human takes over the chat, and his keys may be a draft in the
 * native composer.
 */
export function humanAgentInput(agent: AgentInputTarget | null, turns: Turns): void {
  agent?.humanInput();
  turns.interrupt(TURN_ERRORS.humanInput);
}

/**
 * A viewer's message to the agent terminal, before its bytes are written
 * (peer agents X50). A message of terminal reports only is not the owner
 * typing, whatever source the daemon gave it, since an older daemon says
 * `human` for every message: it retires no prompt and ends no automated turn.
 * Any other message retires the open permission prompt (`retirePrompt`) and,
 * when it says `human`, is human input, in that order as before. The caller
 * writes the bytes unchanged in every case.
 */
export function agentTerminalInput(
  agent: AgentInputTarget | null,
  turns: Turns,
  data: string,
  source: 'human' | 'script',
  retirePrompt: () => void,
): void {
  if (terminalReportsOnly(data)) return;
  retirePrompt();
  if (source === 'human') humanAgentInput(agent, turns);
}

/**
 * The owner's answer to the open permission dialog through `answer-prompt`,
 * just before its key is typed. An owner that declares
 * `promptAnswerKeepsTurn: 1` (peer agents X29, D21) keeps the running exact
 * ask for an approval: the key answers the dialog inside that turn, so a
 * manual-mode chat finishes its tool work and the turn's own reply settles
 * the ask. A deny still ends it as human input: the agent then waits for the
 * owner's own words, and whether its turn end is then reported is not
 * confirmed. An approval with no native turn running, or to an agent whose
 * control cannot keep an ask, is human input too: no dialog of a turn can
 * take the key, so it lands in the composer as a draft. An owner without the
 * capability reads every answer as human input, as before X29.
 */
export function promptAnswerInput(
  agent: AgentInputTarget,
  turns: Turns,
  choice: 'approve' | 'deny',
  keepsTurn: boolean = PROMPT_ANSWER_KEEPS_TURN === 1,
): void {
  if (keepsTurn && choice === 'approve' && agent.control()?.answeredPrompt?.() === true) return;
  humanAgentInput(agent, turns);
}
