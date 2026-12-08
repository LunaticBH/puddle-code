import type { QueryClient } from '@tanstack/react-query';
import type { ProfileParity, SharedConfigApplyResponse } from '@puddle/shared';
import type { parityQueryKey } from '../../../../lib/queries/parity-queries';
import { mergeParityConfig } from './merge';

type ParityKey = ReturnType<typeof parityQueryKey>;

/**
 * Replaces part of the cached report. Answers false when there is no report or `fold`
 * cannot place its change. The login and usage parts were not read again, so the report
 * keeps the age and any stale mark of the read that produced them: a fold never makes an
 * old login or capacity look current.
 */
export async function foldIntoParityReport(
  client: QueryClient,
  key: ParityKey,
  fold: (report: ProfileParity) => ProfileParity | null,
): Promise<boolean> {
  const report = client.getQueryData<ProfileParity>(key);
  const folded = report ? fold(report) : null;
  if (!folded) return false;
  const state = client.getQueryState(key);
  client.setQueryData<ProfileParity>(key, folded, { updatedAt: state?.dataUpdatedAt });
  if (state?.isInvalidated) await client.invalidateQueries({ queryKey: key, refetchType: 'none' });
  return true;
}

/**
 * Folds a shared config reply into the cached report (L3), or marks the report for a read
 * when the reply cannot be placed. A refusal or a lost reply also reads it again, so a
 * changed side shows what is there now.
 */
export async function settleConfigReply(
  client: QueryClient,
  key: ParityKey,
  reply: Pick<SharedConfigApplyResponse, 'accounts'> | undefined,
  only?: 'items',
): Promise<void> {
  const placed =
    reply !== undefined &&
    (await foldIntoParityReport(client, key, (report) =>
      mergeParityConfig(report, reply.accounts, { only }),
    ));
  if (!placed) await client.invalidateQueries({ queryKey: key });
}
