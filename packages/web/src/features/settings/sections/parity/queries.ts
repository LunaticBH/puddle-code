import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  connectorsCheckResponseSchema,
  sharedConfigApplyResponseSchema,
  type SharedConfigCategory,
  type SharedConfigItemRequest,
} from '@puddle/shared';
import { parityQueryKey } from '../../../../lib/queries/parity-queries';
import { api } from '../../../../lib/transport/api';
import type { ParityItemAction } from './parity';
import { foldIntoParityReport, settleConfigReply } from './settle';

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
    onSuccess: async (checked) => {
      const byAccount = new Map(checked.accounts.map((entry) => [entry.account_id, entry]));
      await foldIntoParityReport(client, parityQueryKey(profileId, agent), (report) => ({
        ...report,
        accounts: report.accounts.map((account) => ({
          ...account,
          connectors: byAccount.get(account.account_id)?.connectors ?? account.connectors,
        })),
      }));
    },
  });
}
