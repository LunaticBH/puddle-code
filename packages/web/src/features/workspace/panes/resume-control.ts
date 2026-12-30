import type { Session } from '@puddle/shared';
import { composerResumes } from '../../chat/composer/send-gate';
import { sessionLifecycle } from '../sessions/lifecycle';

type ResumeSession = Pick<Session, 'status' | 'worktree_missing' | 'conversation_missing'> &
  Partial<Pick<Session, 'kind' | 'account_switching'>>;

/**
 * Which control offers Resume for the session a pane shows, so each view
 * draws one (chat-mode roadmap, deviation of 2026-12-30). A chat whose
 * composer stands as Resume keeps that one, in place of Send. The terminal
 * view, and a read-only chat with no composer, use the pane's floating Resume
 * (`PaneSessionOverlay`). Null when the view offers none.
 */
export function paneResumeControl(
  session: ResumeSession,
  view: { chat: boolean; readOnly: boolean },
): 'overlay' | 'composer' | null {
  const switching = session.account_switching !== undefined;
  if (view.chat && composerResumes({ status: session.status, readOnly: view.readOnly, switching }))
    return 'composer';
  return sessionLifecycle(session).resumable ? 'overlay' : null;
}
