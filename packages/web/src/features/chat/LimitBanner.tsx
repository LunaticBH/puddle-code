import { useState } from 'react';
import { Gauge } from 'lucide-react';
import type { Account, Session } from '@puddle/shared';
import { cn } from '../../lib/utils';
import { textAction } from '../../components/ui/recipes';
import { MigrateDialog } from '../workspace/sessions/migration/MigrateDialog';
import { limitText, type ChatLimit } from './activity';
import { useLimitOffer } from './use-limit-offer';
import { useSteadyHeight } from './use-steady-height';

/**
 * A usage limit in the chat (chat-mode C17, roadmap 3.9), with the reset time
 * when it is known and "Continue on <account>" for the account the session
 * menu would offer first (`migration/targets.ts`). The action opens the same
 * `MigrateDialog` as the menu: the same placement continues on the other
 * account, so the chat keeps its history. Without a signed-in target the
 * banner names no action. While an account switch runs (fork 77) it says the
 * chat is moving to another account and names no action either: Puddle is
 * already doing it. Unconfirmed (R15): the whole continue path on a real
 * session, the owner's first priority.
 *
 * A limit on one model says which, and on which account when it is known to
 * be the current account's and no switch runs ("Fable limit reached on b.",
 * K19 and its review, `limitText`). On a host that can say (fork 81), "Continue on" names
 * only an account with capacity left for the session's model
 * (`limit-offer.ts`), and when every other signed-in account is known to be
 * spent the same line says so. Both are words in the one line: no new row.
 * While the host answers, an invisible action keeps the offer's place, and
 * the text carries the action's vertical padding, so the banner keeps one
 * height whether an action shows or not. On a phone the text wraps beside the
 * action, so a longer line can take one more row there than at full width:
 * `useSteadyHeight` keeps the tallest height for one limit, and the banner
 * never shrinks when the action goes (T2).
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
  const offer = useLimitOffer(session, limit);
  const [moving, setMoving] = useState<Account | null>(null);
  const { target, reserve } = offer;
  // A refusal already explains why nothing moved, so it is not repeated.
  const none = limit.refused === undefined ? offer.none : null;
  const steady = useSteadyHeight<HTMLDivElement>(
    `${session.id} ${limit.resetsAt ?? ''} ${limit.model ?? ''}`,
  );
  return (
    <div
      ref={steady}
      data-chat-limit
      data-chat-limit-moving={limit.moving}
      className="island-outline flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-elevated/85 px-3 py-2 text-xs text-fg"
    >
      <Gauge aria-hidden="true" className="size-3.5 shrink-0 text-warning" />
      {/* The action's own vertical padding, so the line keeps one height with or without it. */}
      <span className="min-w-0 flex-1 py-0.5 pointer-coarse:py-2">
        {limitText(limit, now, undefined, offer.account)}
        {none ? ` ${none}` : null}
      </span>
      {target ? (
        <button
          type="button"
          data-chat-limit-action={target.id}
          className={cn(textAction, 'pointer-coarse:min-h-8')}
          onClick={() => setMoving(target)}
        >
          Continue on {target.label}
        </button>
      ) : reserve ? (
        <span
          aria-hidden="true"
          data-chat-limit-reserve
          className={cn(textAction, 'invisible pointer-coarse:min-h-8')}
        >
          Continue on {reserve.label}
        </span>
      ) : null}
      {moving ? (
        <MigrateDialog session={session} target={moving} onClose={() => setMoving(null)} />
      ) : null}
    </div>
  );
}
