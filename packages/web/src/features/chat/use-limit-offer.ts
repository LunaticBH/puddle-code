import { useQuery } from '@tanstack/react-query';
import { continueCapacitySchema, type Account, type Session } from '@puddle/shared';
import { useAccounts, useDaemonVersion } from '../../lib/queries/queries';
import { api } from '../../lib/transport/api';
import { browserTransport } from '../../lib/transport/browser-transport';
import { useCurrentProfileId } from '../profile/profile-store';
import { canMigrateSession } from '../workspace/sessions/migration/targets';
import type { ChatLimit } from './activity';
import {
  continueCapacityPath,
  continueCapacitySupported,
  limitOffer,
  type ContinueCapacityRead,
  type LimitOffer,
} from './limit-offer';

/**
 * The banner's offer for one limit (K19). The host is asked once per shown
 * limit and model, with no polling: the account change event marks the answer
 * stale (`account-events.ts`), so a background usage read that ends, or a
 * login that changes, makes a shown banner ask again. The daemon-free UI
 * preview installs a transport of its own and answers the route itself, so it
 * is not a remote transport.
 */
export function useLimitOffer(
  session: Session,
  limit: ChatLimit,
): LimitOffer<Account> & { account: string | undefined } {
  const profileId = useCurrentProfileId();
  const accounts = useAccounts(profileId ?? undefined).data ?? [];
  const version = useDaemonVersion();
  const supported = continueCapacitySupported(
    version.data?.protocol,
    browserTransport() !== null && import.meta.env.MODE !== 'ui-preview',
  );
  // The session's current account, which the banner names for a limit known to be its own.
  const account = accounts.find((row) => row.id === session.account_id)?.label;
  // While a switch runs the banner names no action, so nothing is asked.
  const offering = limit.moving === undefined && canMigrateSession(session, accounts);
  const capacity = useQuery({
    queryKey: ['continue-capacity', session.id, limit.model ?? null],
    queryFn: async ({ signal }) =>
      continueCapacitySchema.parse(
        await api<unknown>('GET', continueCapacityPath(session.id, limit.model), undefined, signal),
      ),
    enabled: supported && offering,
    // A failed read offers nothing until the next account change event.
    retry: false,
    staleTime: 15_000,
  });
  if (!offering) return { target: null, reserve: null, none: null, account };
  // Until the host's version is known the offer waits, so an older host's
  // offer does not flash before a newer host's answer.
  const read: ContinueCapacityRead = version.isPending
    ? { state: 'pending' }
    : !supported
      ? { state: 'legacy' }
      : capacity.isError
        ? { state: 'failed' }
        : capacity.data !== undefined
          ? { state: 'known', capacity: capacity.data }
          : { state: 'pending' };
  return { ...limitOffer(accounts, session, read), account };
}
