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

export interface ContinueLine {
  /** `refused` is a warning: the host would refuse the message, and the switch with it. */
  state: 'continues' | 'waits' | 'refused';
  text: string;
}

/**
 * The dialog's line, by the daemon's own rule (`manualContinuePrompt`): a
 * running turn sends nothing, an unanswered last turn sends the message unless
 * it is blank, and a finished one sends nothing. Null while what decides it is
 * not known yet, or cannot be read: the line then stays empty rather than
 * guess. The session's `limit_reached_at` is not used: it may come from a plain
 * screen match, which the daemon never acts on, and the page cannot tell which.
 * The daemon decides again when the owner confirms, and the reviewed `busy` is
 * in the fingerprint it checks, so only an idle turn that ends in between can
 * change the outcome.
 */
export function continueLine(input: {
  /** Whether a turn runs, from the review read in this opening. Null until it answers. */
  busy: boolean | null;
  turn: LastTurnState | 'pending';
  /** The continue message in effect, null while the profile's settings are unread. */
  template: string | null;
}): ContinueLine | null {
  if (input.busy === null) return null;
  if (input.busy)
    return { state: 'waits', text: 'The running turn is stopped, so nothing is sent.' };
  if (input.turn === 'settled')
    return { state: 'waits', text: 'The last turn finished, so nothing is sent.' };
  if (input.turn !== 'unanswered' || input.template === null) return null;
  if (!input.template.trim())
    return { state: 'waits', text: 'The continue message is blank, so nothing is sent.' };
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
    text: `Continues the interrupted turn by sending “${input.template}”`,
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
  });
}
