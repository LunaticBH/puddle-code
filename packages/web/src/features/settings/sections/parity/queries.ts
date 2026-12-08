import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  connectorsCheckResponseSchema,
  sharedConfigApplyResponseSchema,
  type ProfileParity,
  type SharedConfigApplyResponse,
  type SharedConfigCategory,
  type SharedConfigItemRequest,
} from '@puddle/shared';
import { parityQueryKey } from '../../../../lib/queries/parity-queries';
import { api } from '../../../../lib/transport/api';
import { mergeParityConfig } from './merge';
import type { ParityItemAction } from './parity';

/** An owner action on one item, with the digests the owner reviewed. */
export interface ParityItemRequest {
  action: ParityItemAction;
  accountId: number;
  category: SharedConfigCategory;
  name: string;
  accountSha256: string | null;
  sharedSha256: string | null;
}

/**
 * Folds a shared config reply into the cached report (L3), or marks the report for a read
 * when the reply cannot be placed. A refusal or a lost reply also reads it again, so a
 * changed side shows what is there now.
 */
function settleConfigReply(
  client: QueryClient,
  key: ReturnType<typeof parityQueryKey>,
  reply: SharedConfigApplyResponse | undefined,
  only?: 'items',
): Promise<void> {
  const report = client.getQueryData<ProfileParity>(key);
  const merged = reply && report ? mergeParityConfig(report, reply.accounts, { only }) : null;
  if (!merged) return client.invalidateQueries({ queryKey: key });
  client.setQueryData<ProfileParity>(key, merged);
  return Promise.resolve();
}

/**
 * "Use shared" (reset) and "Make this the shared version" (adopt). Never retried: a lost
 * reply may follow a file that was replaced. A reply is folded into the cached report.
 * Use shared replies with the one item it changed, adopt with every account.
 */
export function useParityItemAction(profileId: string, agent: string) {
  const client = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: async (request: ParityItemRequest) => {
      const body: SharedConfigItemRequest = {
        account_id: request.accountId,
        category: request.category,
        name: request.name,
        expected_account_sha256: request.accountSha256,
        expected_shared_sha256: request.sharedSha256,
      };
      return sharedConfigApplyResponseSchema.parse(
        await api('POST', `/api/profiles/${profileId}/shared-config/${request.action}`, body),
      );
    },
    onSettled: (reply, _error, request) =>
      settleConfigReply(
        client,
        parityQueryKey(profileId, agent),
        reply,
        request.action === 'reset' ? 'items' : undefined,
      ),
  });
}

/** POST .../shared-config/apply after the owner edited the shared folder. */
export function useApplySharedConfig(profileId: string, agent: string) {
  const client = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: async () =>
      sharedConfigApplyResponseSchema.parse(
        await api('POST', `/api/profiles/${profileId}/shared-config/apply`),
      ),
    onSettled: (reply) => settleConfigReply(client, parityQueryKey(profileId, agent), reply),
  });
}

/**
 * The connectors check, only on request (it starts every configured MCP server). Its answer
 * is folded into the cached report. The next read of the report says `not_checked` again.
 */
export function useCheckConnectors(profileId: string, agent: string) {
  const client = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: async () =>
      connectorsCheckResponseSchema.parse(
        await api(
          'POST',
          `/api/profiles/${profileId}/parity/connectors?agent=${encodeURIComponent(agent)}`,
        ),
      ),
    onSuccess: (checked) => {
      const byAccount = new Map(checked.accounts.map((entry) => [entry.account_id, entry]));
      client.setQueryData<ProfileParity>(parityQueryKey(profileId, agent), (report) =>
        report
          ? {
              ...report,
              accounts: report.accounts.map((account) => ({
                ...account,
                connectors: byAccount.get(account.account_id)?.connectors ?? account.connectors,
              })),
            }
          : report,
      );
    },
  });
}
