import { useQuery } from '@tanstack/react-query';
import {
  continuePromptRefusal,
  continueTemplate,
  LAST_TURN_ENTRIES,
  lastTurnState,
  supportsApplicationFeature,
  type LastTurnState,
  type Session,
} from '@puddle/shared';
import { fetchTranscriptPage } from '../../../chat/queries';
import { useProfileSettings } from '../../../../lib/queries/queries';

/**
 * From 28.66 a switch by hand sends the profile's continue message when the
 * session stopped mid-turn (SPEC §5, "Continue prompt"). An older host never
 * does, so the dialog says nothing about it there.
 */
export const MANUAL_CONTINUE_FEATURE = { major: 28, minor: 66 } as const;

export function manualContinueSupported(
  protocol: { major: number; minor: number } | undefined,
): boolean {
  return supportsApplicationFeature(protocol, MANUAL_CONTINUE_FEATURE);
}

/**
 * From 28.69 the switch also continues a running turn, and one whose newest
 * record is a tool call with no result (K15). An older host sends nothing then.
 */
export const RUNNING_CONTINUE_FEATURE = { major: 28, minor: 69 } as const;

export function runningContinueSupported(
  protocol: { major: number; minor: number } | undefined,
): boolean {
  return supportsApplicationFeature(protocol, RUNNING_CONTINUE_FEATURE);
}

export interface ContinueLine {
  /** `refused` is a warning: the host would refuse the message, and the switch with it. */
  state: 'continues' | 'waits' | 'refused';
  text: string;
}

const STOPPED = 'The running turn is stopped, so nothing is sent.';

/**
 * The dialog's line, by the daemon's own rule (`manualContinuePrompt`). On a
 * 28.69 host the transcript decides when it can: an unanswered or in-flight
 * turn sends the message unless it is blank, a finished one sends nothing even
 * while the status reads running, and when the transcript cannot say a running
 * turn sends. An older host sends nothing for a running turn or a tool call
 * with no result. Null while what decides it is not known yet, or cannot be
 * read: the line then stays empty rather than guess. The session's
 * `limit_reached_at` is not used: it may come from a plain screen match, which
 * the daemon never acts on, and the page cannot tell which. The daemon decides
 * again when the owner confirms, and the reviewed `busy` is in the fingerprint
 * it checks, so a turn that started since refuses the switch. A turn that ends
 * in between sends nothing.
 */
export function continueLine(input: {
  /** Whether a turn runs, from the review read in this opening. Null until it answers. */
  busy: boolean | null;
  turn: LastTurnState | 'pending';
  /** The continue message in effect, null while the profile's settings are unread. */
  template: string | null;
  /** The host continues a running turn too (`RUNNING_CONTINUE_FEATURE`). */
  running?: boolean;
  /** The target account's label. */
  to?: string;
}): ContinueLine | null {
  if (input.busy === null) return null;
  const running = input.running === true;
  if (!running && (input.busy || input.turn === 'in_flight'))
    return { state: 'waits', text: STOPPED };
  if (input.turn === 'settled')
    return {
      state: 'waits',
      text: input.busy
        ? 'The last reply finished, so nothing is sent.'
        : 'The last turn finished, so nothing is sent.',
    };
  // A turn that runs now, by the transcript or (when it cannot say) the status.
  const live = input.turn === 'in_flight' || (input.busy && input.turn !== 'pending');
  if ((!live && input.turn !== 'unanswered') || input.template === null) return null;
  if (!input.template.trim())
    return {
      state: 'waits',
      text: live
        ? 'The running turn is stopped. The continue message is blank, so nothing is sent.'
        : 'The continue message is blank, so nothing is sent.',
    };
  // The host's own check before the stop (`continuePromptRefusal`). The Windows
  // command-line check depends on how the host starts the agent and is not
  // repeated here.
  if (continuePromptRefusal(input.template))
    return {
      state: 'refused',
      text: 'Switching is refused until the continue message is changed in Settings.',
    };
  return {
    state: 'continues',
    text: live
      ? `The running turn is stopped, then continued on ${input.to ?? 'the other account'} by sending “${input.template}”`
      : `Continues the interrupted turn by sending “${input.template}”`,
  };
}

/**
 * The line for `session` moving within `profileId`, with `busy` from the
 * review read in this opening. Reads the newest transcript page (16 entries,
 * the route the chat view uses) once per opening. A failed read leaves the
 * line empty. Nothing here polls.
 */
export function useContinueLine(
  session: Session,
  profileId: string,
  supported: boolean,
  busy: boolean | null,
  target: { label: string; running: boolean },
): ContinueLine | null {
  const settings = useProfileSettings(supported ? profileId : undefined);
  const turn = useQuery({
    queryKey: ['migration-last-turn', session.id],
    queryFn: async ({ signal }): Promise<LastTurnState> => {
      const page = await fetchTranscriptPage(session.id, { limit: LAST_TURN_ENTRIES }, signal);
      return page.pending ? 'unknown' : lastTurnState(page.entries);
    },
    enabled: supported && session.agent_session_ref != null,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
  });
  if (!supported) return null;
  const state: LastTurnState | 'pending' = turn.isError ? 'unknown' : (turn.data ?? 'pending');
  return continueLine({
    busy,
    turn: state,
    template: settings.data ? continueTemplate(settings.data.autoContinueTemplate) : null,
    running: target.running,
    to: target.label,
  });
}
