/**
 * The row action's one request (artifacts and schedules A4, roadmap 3.3): A3's
 * `POST /api/projects/:id/artifacts/chats`. A runner sends it at most once.
 *
 * - Started: the session lists are invalidated and the new chat is handed to
 *   the opener once.
 * - Refused: the daemon answered with its error envelope below 500, so nothing
 *   started, and its message is shown.
 * - Anything else is a lost reply. The chat may exist, so the session lists
 *   are invalidated, the popover says so, and nothing is sent again.
 */
import type { QueryClient } from '@tanstack/react-query';
import type { ArtifactChatReply, ArtifactChatRequest, Session } from '@puddle/shared';
import { useDaemonVersion } from '../../lib/queries/queries';
import { api, ApiError } from '../../lib/transport/api';
import { browserTransport } from '../../lib/transport/browser-transport';
import { artifactActionsOffered } from './artifact-actions';

export const ARTIFACT_CHAT_LOST = 'The request may have started a chat. Check the chat list.';

export type ArtifactChatOutcome =
  | { kind: 'started'; session: Session }
  | { kind: 'refused'; message: string }
  | { kind: 'uncertain'; message: string };

/** True when the daemon itself refused, so no chat was started. */
function definiteRefusal(error: unknown): error is ApiError {
  return error instanceof ApiError && error.code !== 'unknown' && error.status < 500;
}

function invalidateChats(qc: QueryClient, projectId: string): void {
  void qc.invalidateQueries({ queryKey: ['sessions'] });
  void qc.invalidateQueries({ queryKey: ['project', projectId] });
  void qc.invalidateQueries({ queryKey: ['project-catalogue'] });
}

/**
 * A runner for one popover: `send` posts the first time it is called and
 * answers null on every later call, in flight or settled.
 */
export function artifactChatSender(deps: {
  qc: QueryClient;
  projectId: string;
  /** Opens the new chat focused. Called once, on a started reply. */
  onStarted: (session: Session) => void;
}): { send: (body: ArtifactChatRequest) => Promise<ArtifactChatOutcome | null> } {
  let sent = false;
  return {
    async send(body) {
      if (sent) return null;
      sent = true;
      try {
        const reply = await api<ArtifactChatReply>(
          'POST',
          `/api/projects/${deps.projectId}/artifacts/chats`,
          body,
        );
        invalidateChats(deps.qc, deps.projectId);
        deps.onStarted(reply.session);
        return { kind: 'started', session: reply.session };
      } catch (error) {
        if (definiteRefusal(error)) return { kind: 'refused', message: error.message };
        invalidateChats(deps.qc, deps.projectId);
        return { kind: 'uncertain', message: ARTIFACT_CHAT_LOST };
      }
    },
  };
}

/**
 * `artifactActionsOffered` for this window. The daemon-free UI preview
 * installs a transport of its own and answers the route itself, so it is not
 * remote. A version not read yet offers nothing.
 */
export function useArtifactActionsOffered(): boolean {
  const version = useDaemonVersion();
  const remote = browserTransport() !== null && import.meta.env.MODE !== 'ui-preview';
  return artifactActionsOffered(version.data?.protocol, remote);
}
