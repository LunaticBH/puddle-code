import { useState } from 'react';
import { Gauge } from 'lucide-react';
import type { Account, Session } from '@puddle/shared';
import { cn } from '../../lib/utils';
import { textAction } from '../../components/ui/recipes';
import { useAccounts } from '../../lib/queries/queries';
import { useCurrentProfileId } from '../profile/profile-store';
import { MigrateDialog } from '../workspace/sessions/migration/MigrateDialog';
import { firstMigrationTarget } from '../workspace/sessions/migration/targets';
import { limitText, type ChatLimit } from './activity';

/**
 * A usage limit in the chat (chat-mode C17, roadmap 3.9), with the reset time
 * when it is known and "Continue on <account>" for the account the session
 * menu would offer first (`migration/targets.ts`). The action opens the same
 * `MigrateDialog` as the menu: the same placement continues on the other
 * account, so the chat keeps its history. Without a signed-in target the
 * banner names no action. While an account switch runs (28.67) it says the
 * chat is moving to another account and names no action either: Puddle is
 * already doing it. Unconfirmed (R15): the whole continue path on a real
 * session, the owner's first priority.
 */
export function LimitBanner({
  session,
  limit,
  now,
}: {
  session: Session;
  limit: ChatLimit;
  now: number;
}) {
  const profileId = useCurrentProfileId();
  const accounts = useAccounts(profileId ?? undefined);
  const [moving, setMoving] = useState<Account | null>(null);
  const target =
    limit.moving === undefined ? firstMigrationTarget(accounts.data ?? [], session) : null;
  return (
    <div
      data-chat-limit
      data-chat-limit-moving={limit.moving}
      className="island-outline flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-elevated/85 px-3 py-2 text-xs text-fg"
    >
      <Gauge aria-hidden="true" className="size-3.5 shrink-0 text-warning" />
      <span className="min-w-0 flex-1">{limitText(limit, now)}</span>
      {target ? (
        <button
          type="button"
          data-chat-limit-action={target.id}
          className={cn(textAction, 'pointer-coarse:min-h-8')}
          onClick={() => setMoving(target)}
        >
          Continue on {target.label}
        </button>
      ) : null}
      {moving ? (
        <MigrateDialog session={session} target={moving} onClose={() => setMoving(null)} />
      ) : null}
    </div>
  );
}
