import { useQuery } from '@tanstack/react-query';
import {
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
  state: 'continues' | 'waits';
  text: string;
}

/**
 * The dialog's line, by the daemon's own rule: the message is sent at a
 * recorded limit or over an unanswered last turn, unless it is blank. Null
 * while what decides it is not known yet, or cannot be read: the line then
 * stays empty rather than guess. The daemon decides again when the owner
 * confirms, so a turn that ends in between can still change the outcome.
 */
export function continueLine(input: {
  limitReachedAt: string | null;
  turn: LastTurnState | 'pending';
  /** The continue message in effect, null while the profile's settings are unread. */
  template: string | null;
}): ContinueLine | null {
  const interrupted = input.limitReachedAt !== null || input.turn === 'unanswered';
  if (!interrupted)
    return input.turn === 'settled'
      ? { state: 'waits', text: 'The last turn finished, so nothing is sent.' }
      : null;
  if (input.template === null) return null;
  if (!input.template.trim())
    return { state: 'waits', text: 'The continue message is blank, so nothing is sent.' };
  return {
    state: 'continues',
    text: `Continues the interrupted turn by sending “${input.template}”`,
  };
}

/**
 * The line for `session` moving within `profileId`. Reads the newest
 * transcript page (16 entries, the route the chat view uses) once per
 * opening, and only when no limit already decides it. A failed read leaves
 * the line empty. Nothing here polls.
 */
export function useContinueLine(
  session: Session,
  profileId: string,
  supported: boolean,
): ContinueLine | null {
  const limitReachedAt = session.limit_reached_at ?? null;
  const settings = useProfileSettings(supported ? profileId : undefined);
  const turn = useQuery({
    queryKey: ['migration-last-turn', session.id],
    queryFn: async ({ signal }): Promise<LastTurnState> => {
      const page = await fetchTranscriptPage(session.id, { limit: LAST_TURN_ENTRIES }, signal);
      return page.pending ? 'unknown' : lastTurnState(page.entries);
    },
    enabled: supported && limitReachedAt === null && session.agent_session_ref != null,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
  });
  if (!supported) return null;
  const state: LastTurnState | 'pending' = turn.isError
    ? 'unknown'
    : (turn.data ?? (limitReachedAt === null ? 'pending' : 'unknown'));
  return continueLine({
    limitReachedAt,
    turn: state,
    template: settings.data ? continueTemplate(settings.data.autoContinueTemplate) : null,
  });
}
