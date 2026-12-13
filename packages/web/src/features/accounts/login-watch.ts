import {
  accountsVerifyResponseSchema,
  loginCloseResponseSchema,
  supportsApplicationFeature,
  type LoginCloseResponse,
} from '@puddle/shared';
import { api } from '../../lib/transport/api';

/**
 * The login watch's browser side (K21, protocol 28.73): telling the host that
 * the login dialog closed, and asking it to check the shown accounts again when
 * Settings, Accounts opens. Both routes are local/SSH only.
 */
export const LOGIN_WATCH_FEATURE = { major: 28, minor: 73 } as const;

/** Settings asks for the re-check at most this often per profile; the host limits it too. */
export const VERIFY_INTERVAL_MS = 60_000;

export function loginWatchSupported(
  protocol: { major: number; minor: number } | null | undefined,
  remote: boolean,
): boolean {
  return !remote && supportsApplicationFeature(protocol, LOGIN_WATCH_FEATURE);
}

/** Whether a re-check for `profileId` is due, recording it when it is. */
export function verifyDue(seen: Map<string, number>, profileId: string, now: number): boolean {
  const last = seen.get(profileId);
  if (last !== undefined && now - last < VERIFY_INTERVAL_MS) return false;
  seen.set(profileId, now);
  return true;
}

/** The dialog closed by its X, Escape or a click outside: the host checks the sign-in now. */
export async function closeLogin(accountId: number): Promise<LoginCloseResponse> {
  return loginCloseResponseSchema.parse(
    await api<unknown>('POST', `/api/accounts/${accountId}/login/close`),
  );
}

/** Starts the host's background re-check. Its answers arrive as account change events. */
export async function verifyAccounts(profileId: string): Promise<number> {
  const reply = accountsVerifyResponseSchema.parse(
    await api<unknown>('POST', '/api/accounts/verify', { profile_id: profileId }),
  );
  return reply.checking;
}
