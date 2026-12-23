import type { PeerAskReason } from '@puddle/shared';

/**
 * The texts only Claude Code's own drivers end an exact turn with (peer agents
 * X47, D37). A retained result carries them as its `error`, and the Claude
 * Code adapter's `turnFailureReasons` maps each to the reason a peer ask
 * reports. The provider-neutral texts are in `agents/turn-errors.ts`.
 *
 * Never change a value: an older pinned owner still writes the text it was
 * built with.
 */
export const CLAUDE_TURN_ERRORS = Object.freeze({
  /**
   * In print mode Claude denied a tool that would have asked, so the headless
   * turn is not reported as successful work (`headless.ts`). Nobody can answer
   * a question in a headless chat.
   */
  permissionNeeded:
    'Claude requires tool permission; use interactive mode or configure the account permissions',
} as const);

const REASONS: Record<keyof typeof CLAUDE_TURN_ERRORS, PeerAskReason> = {
  permissionNeeded: 'permission_needed',
};

/**
 * The Claude Code adapter's `turnFailureReasons`: each Claude Code text and
 * the reason a peer ask reports for it (X47). A text Claude sends itself is
 * none of these and reads as `other`.
 */
export const CLAUDE_TURN_FAILURE_REASONS: Readonly<Record<string, PeerAskReason>> = Object.freeze(
  Object.fromEntries(
    (Object.keys(REASONS) as Array<keyof typeof CLAUDE_TURN_ERRORS>).map((key) => [
      CLAUDE_TURN_ERRORS[key],
      REASONS[key],
    ]),
  ),
);
