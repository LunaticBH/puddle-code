import type { AgentNotification, NotificationContent, Session } from '@puddle/shared';
import type { SessionServiceDeps } from './service.js';
import type { AccountStore } from '../db/stores/accounts.js';
import type { StatusPatterns } from '../agents/adapter.js';
import { stripAnsi } from '../pty/ansi.js';

/**
 * The body of an agent notification for a session whose account reached its
 * usage limit. It names the session menu action that moves the conversation to
 * another account of the profile (SPEC §5, "Limit detection"), so it is only
 * used when that action exists.
 */
export const LIMIT_NOTIFICATION_BODY =
  'Usage limit reached. Choose Continue on… in the session menu to switch accounts.';

/** The body for a session at its usage limit when the menu offers no account to move to. */
export const LIMIT_ONLY_NOTIFICATION_BODY = 'Usage limit reached.';

/**
 * Whether the session menu offers to move this session to another account. It
 * follows the web menu's rule (SPEC §5): an agent session that is not archived
 * and still has its worktree, in a profile holding another account of its agent.
 */
export function canContinueElsewhere(
  session: Session,
  accounts: Pick<AccountStore, 'get' | 'list'>,
): boolean {
  if (
    session.kind !== 'agent' ||
    session.worktree_missing ||
    session.status === 'archived' ||
    session.account_id === null
  )
    return false;
  try {
    const own = accounts.get(session.account_id);
    return accounts
      .list(own.profile_id)
      .some((a) => a.agent_type === session.agent_type && a.id !== own.id);
  } catch {
    // An unreadable account names no action rather than one that may not exist.
    return false;
  }
}

/** The notification body for a session at its usage limit. */
export function limitNotificationBody(
  session: Session,
  accounts: Pick<AccountStore, 'get' | 'list'>,
): string {
  return canContinueElsewhere(session, accounts)
    ? LIMIT_NOTIFICATION_BODY
    : LIMIT_ONLY_NOTIFICATION_BODY;
}

export function notificationSnippet(text: string, patterns?: StatusPatterns): string {
  const ignored = patterns
    ? [...patterns.waitingInput, ...(patterns.busy ?? []), ...(patterns.limitReached ?? [])]
    : [];
  const lines = stripAnsi(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line &&
        !/^[\s─━═\-_=│┌┐└┘╭╮╰╯›❯>$]+$/u.test(line) &&
        !ignored.some((pattern) =>
          new RegExp(pattern.source, pattern.flags.replace('g', '')).test(line),
        ),
    );
  const compact = lines
    .join(' ')
    // eslint-disable-next-line no-control-regex -- OS banners must not retain terminal controls.
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return compact.length > 256 ? `${compact.slice(0, 255).trimEnd()}…` : compact;
}

export async function notificationContent(
  session: Session,
  reason: AgentNotification['reason'],
  deps: Pick<SessionServiceDeps, 'ptys' | 'adapters' | 'accounts'>,
  capturedScreen?: Promise<string>,
): Promise<NotificationContent> {
  // Capture before yielding: exit releases the screen and native rebinding moves it.
  const screen = (capturedScreen ?? deps.ptys.notificationOutput(session.id)).catch(() => '');
  if (session.limit_reached_at)
    return {
      title: notificationTitle(session),
      body: limitNotificationBody(session, deps.accounts),
      project: session.project_id,
      session: session.id,
    };
  const adapter = session.agent_type ? deps.adapters.get(session.agent_type) : undefined;
  let reply: string | null = null;
  if (adapter?.notificationOutput && session.account_id && session.agent_session_ref) {
    reply = await adapter
      .notificationOutput(session.agent_session_ref, deps.accounts.get(session.account_id))
      .catch(() => null);
  }
  const body = reply
    ? notificationSnippet(reply)
    : notificationSnippet((await screen).split('\n').slice(-8).join('\n'), adapter?.statusPatterns);
  return {
    title: notificationTitle(session),
    body: body || (reason === 'exited' ? 'Agent finished running' : 'Waiting for your input'),
    project: session.project_id,
    session: session.id,
  };
}

export function notificationTitle(session: Session): string {
  return (
    notificationSnippet(
      session.title ?? session.agent_title ?? session.osc_title ?? session.id.slice(0, 8),
    ).slice(0, 160) || 'Puddle'
  );
}
