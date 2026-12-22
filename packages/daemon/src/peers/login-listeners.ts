import type { Account } from '@puddle/shared';

/**
 * One account login hook shared by several listeners (peer agents X10). The
 * peer revocation runs first, so a logout withholds the caller grant before
 * anything else can fail (roadmap 3.3, rule 4). Each listener then runs on its
 * own, so one that throws skips no other.
 */
export function loginChangedListeners(
  revoke: (accountId: number) => Promise<unknown>,
  ...listeners: Array<(account: Account) => void>
): (account: Account) => void {
  return (account) => {
    try {
      // The store revokes synchronously and rotates after: the promise only settles the files.
      revoke(account.id).catch(() => undefined);
    } catch {
      // A grant store never fails a login change.
    }
    for (const listener of listeners) {
      try {
        listener(account);
      } catch (error) {
        console.warn(
          `account ${account.id}: a login listener failed (${error instanceof Error ? error.name : 'unknown'})`,
        );
      }
    }
  };
}
