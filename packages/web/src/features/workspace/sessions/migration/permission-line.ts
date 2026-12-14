import {
  supportsApplicationFeature,
  type Account,
  type AgentType,
  type MigrationPreflight,
  type Session,
} from '@puddle/shared';
import { useAgents, useProfileSettings } from '../../../../lib/queries/queries';

/**
 * From 28.76 the agent list marks an agent whose host checks a switch that
 * turns skip-permissions off (`skip_downgrade_check`), and the preflight,
 * asked with `permissions=1`, says whether that switch is refused (K25 review).
 */
export const SKIP_DOWNGRADE_FEATURE = { major: 28, minor: 76 } as const;

export function skipDowngradeSupported(
  protocol: { major: number; minor: number } | undefined,
): boolean {
  return supportsApplicationFeature(protocol, SKIP_DOWNGRADE_FEATURE);
}

export interface PermissionLine {
  /**
   * `prompts` and `refused` are warnings. `unknown` keeps the line's room empty
   * until the gate (or the preflight's answer) is read. `unchecked` says,
   * muted, that it could not be read.
   */
  state: 'kept' | 'prompts' | 'refused' | 'unknown' | 'unchecked';
  text: string;
}

/**
 * What the host says of a switch that turns skip-permissions off: `refused`
 * is null until the preflight answers, and `unread` means its read failed.
 */
export interface PermissionDowngrade {
  refused: boolean | null;
  unread?: boolean;
}

/**
 * The dialog's permission line (K12), by the launch's own rule (SPEC §11): a
 * session that runs without permission prompts keeps running without them
 * only on an account that opted in under an open profile gate. Otherwise the
 * switch turns prompts on. A session with prompts gets no line. The account's
 * opt-in is known at once, so a target that did not opt in warns from the
 * first frame. `allowed` is the profile gate, null while it is unread.
 * `unread` means its read failed, so the line says it could not check.
 *
 * `downgrade` is given only for an agent whose host checks such a switch
 * (K25 review): an agent that keeps running a conversation with the
 * permissions it saved, such as Codex 0.154+, cannot have prompts put back,
 * so the host refuses the switch. The line then waits for the preflight
 * rather than promise that prompts return, and says when it is refused.
 */
export function permissionLine(input: {
  sessionSkips: boolean;
  targetOptedIn: boolean;
  allowed: boolean | null;
  unread?: boolean;
  label: string;
  downgrade?: PermissionDowngrade;
}): PermissionLine | null {
  if (!input.sessionSkips) return null;
  // The account opted in, so a closed gate is named instead.
  const cause = !input.targetOptedIn ? 'account' : input.allowed === false ? 'gate' : null;
  if (cause !== null && input.downgrade) {
    if (input.downgrade.refused === true)
      return {
        state: 'refused',
        text:
          cause === 'account'
            ? `Switching is refused, since ${input.label} does not skip permission prompts and this agent would keep running the conversation without them.`
            : 'Switching is refused, since this profile no longer allows skipping permission prompts and this agent would keep running the conversation without them.',
      };
    if (input.downgrade.refused === null)
      return input.downgrade.unread
        ? {
            state: 'unchecked',
            text: `Could not check whether permission prompts return on ${input.label}.`,
          }
        : { state: 'unknown', text: '' };
  }
  if (cause === 'account')
    return {
      state: 'prompts',
      text: `Permission prompts return on ${input.label}, which does not skip them.`,
    };
  if (cause === 'gate')
    return {
      state: 'prompts',
      text: `Permission prompts return on ${input.label}, since this profile no longer allows skipping them.`,
    };
  if (input.allowed === null)
    return input.unread
      ? {
          state: 'unchecked',
          text: `Could not check whether permission prompts return on ${input.label}.`,
        }
      : { state: 'unknown', text: '' };
  return { state: 'kept', text: 'Continues without permission prompts.' };
}

/**
 * What the line knows of a refused switch, or undefined when it says at once
 * that prompts return: an older host, or an agent the agent list says its host
 * does not check. An agent the list does not name yet waits for the
 * preflight, so the line never promises prompts the host would refuse.
 * `review` is the preflight held (from this opening or kept from the last).
 */
export function permissionDowngrade(input: {
  supported: boolean;
  agents: readonly Pick<AgentType, 'id' | 'skip_downgrade_check'>[] | undefined;
  agent: string | null;
  review: Pick<MigrationPreflight, 'skip_downgrade_refused'> | undefined;
  failed: boolean;
}): PermissionDowngrade | undefined {
  if (!input.supported) return undefined;
  const listed = input.agents?.find((agent) => agent.id === input.agent);
  if (input.agents !== undefined && listed?.skip_downgrade_check !== true) return undefined;
  if (input.review) return { refused: input.review.skip_downgrade_refused ?? false };
  return input.failed ? { refused: null, unread: true } : { refused: null };
}

/**
 * The line for `session` moving to `target`. Reads the profile's settings only
 * for a session that runs without prompts, through the query Settings and the
 * continue line share, so an opening usually finds them in the cache. The
 * agent list is taken from the cache, and read once only when none is held.
 * Nothing here polls.
 */
export function usePermissionLine(
  session: Session,
  target: Account,
  host: {
    supported: boolean;
    review: Pick<MigrationPreflight, 'skip_downgrade_refused'> | undefined;
    failed: boolean;
  },
): PermissionLine | null {
  const settings = useProfileSettings(session.skip_permissions ? target.profile_id : undefined);
  const agents = useAgents({ cached: true });
  return permissionLine({
    sessionSkips: session.skip_permissions,
    targetOptedIn: target.skip_permissions_default,
    allowed: settings.data ? settings.data.allowSkipPermissions === true : null,
    unread: settings.isError,
    label: target.label,
    downgrade: session.skip_permissions
      ? permissionDowngrade({
          supported: host.supported,
          agents: agents.data,
          agent: session.agent_type,
          review: host.review,
          failed: host.failed,
        })
      : undefined,
  });
}
