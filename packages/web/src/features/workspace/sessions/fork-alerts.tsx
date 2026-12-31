import type { Session } from '@puddle/shared';
import { Gauge, Link2, type LucideProps } from 'lucide-react';

/**
 * What the fork's marks need beyond the session row: whether the session menu
 * offers "Continue on…" and the peer caller's text. Callers without them (the
 * session menus, the phone list) still show the limit mark with its short text.
 */
export interface ForkAlertContext {
  /** The session menu offers Continue on (another account of the agent). */
  canMigrate?: boolean;
  /**
   * The link glyph's text for a chat another chat started (peer agents X22):
   * "Started by {caller title}, {pattern}, {access}".
   */
  peerTooltip?: string;
}

function LimitIcon(props: LucideProps) {
  return <Gauge role="img" data-session-limit="" {...props} />;
}

function PeerIcon(props: LucideProps) {
  return <Link2 role="img" data-session-peer="" {...props} />;
}

/**
 * The fork's entries in upstream's per-session marks (`sessionAlerts`): the
 * peer link and the usage limit. Each is drawn wherever upstream draws its own.
 */
export function forkSessionAlerts(session: Session, context: ForkAlertContext = {}) {
  return {
    peer: {
      shown: context.peerTooltip !== undefined,
      icon: PeerIcon,
      label: context.peerTooltip ?? '',
      tone: 'text-fg-muted',
    },
    limit: {
      shown: !!session.limit_reached_at && session.status !== 'archived',
      icon: LimitIcon,
      // Name the menu action only when the menu offers it (another account of the agent).
      label: context.canMigrate
        ? 'Usage limit reached. Continue on another account from the session menu'
        : 'Usage limit reached',
      tone: 'text-warning',
    },
  };
}
