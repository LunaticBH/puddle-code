import type { Session } from '@puddle/shared';
import type { AgentAdapter } from '../agents/adapter.js';

/**
 * Whether a chat a peer creates launches with no prompt at all, not even the
 * profile's folder note (peer agents X37, X40, D29, D35). Shared by start
 * (X12) and the hand over of a move (X16), so both decide the same way.
 *
 * A headless chat, or an interactive one whose adapter declares
 * `promptlessAsk`, gets `launchNote: 'omit'`: the note goes in its first
 * ask instead. Any other interactive chat keeps the note as its launch
 * prompt, so its control waits for that turn before the first ask. The task,
 * a briefing or a note of the caller's is never part of the launch.
 */
export function peerOmitsLaunchNote(
  adapter: Pick<AgentAdapter, 'promptlessAsk'>,
  mode: NonNullable<Session['agent_mode']>,
): boolean {
  return mode === 'headless' || adapter.promptlessAsk !== undefined;
}
