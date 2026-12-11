import type { Account, Session } from '@puddle/shared';
import { useProfileSettings } from '../../../../lib/queries/queries';

export interface PermissionLine {
  /**
   * `prompts` is a warning. `unknown` keeps the line's room empty until the
   * gate is read. `unchecked` says, muted, that the gate could not be read.
   */
  state: 'kept' | 'prompts' | 'unknown' | 'unchecked';
  text: string;
}

/**
 * The dialog's permission line (K12), by the launch's own rule (SPEC §11): a
 * session that runs without permission prompts keeps running without them
 * only on an account that opted in under an open profile gate. Otherwise the
 * switch turns prompts on. A session with prompts gets no line. The account's
 * opt-in is known at once, so a target that did not opt in warns from the
 * first frame. `allowed` is the profile gate, null while it is unread.
 * `unread` means its read failed, so the line says it could not check.
 */
export function permissionLine(input: {
  sessionSkips: boolean;
  targetOptedIn: boolean;
  allowed: boolean | null;
  unread?: boolean;
  label: string;
}): PermissionLine | null {
  if (!input.sessionSkips) return null;
  if (!input.targetOptedIn)
    return {
      state: 'prompts',
      text: `Permission prompts return on ${input.label}, which does not skip them.`,
    };
  // The account opted in, so the line names the closed gate instead.
  if (input.allowed === false)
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
 * The line for `session` moving to `target`. Reads the profile's settings only
 * for a session that runs without prompts, through the query Settings and the
 * continue line share, so an opening usually finds them in the cache. Nothing
 * here polls.
 */
export function usePermissionLine(session: Session, target: Account): PermissionLine | null {
  const settings = useProfileSettings(session.skip_permissions ? target.profile_id : undefined);
  return permissionLine({
    sessionSkips: session.skip_permissions,
    targetOptedIn: target.skip_permissions_default,
    allowed: settings.data ? settings.data.allowSkipPermissions === true : null,
    unread: settings.isError,
    label: target.label,
  });
}
