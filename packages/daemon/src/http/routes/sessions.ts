import { requestAuthority } from '../../security/middleware.js';
import { existsSync } from 'node:fs';
import { Hono, type Context } from 'hono';
import {
  agentSettingsRequestSchema,
  compactSessions,
  createSessionRequestSchema,
  FORK_OVERVIEW_QUERY,
  withForkColumns,
  handoffSessionRequestSchema,
  migrateSessionRequestSchema,
  migrationPreflightQuerySchema,
  patchSessionRequestSchema,
  promptAnswerRequestSchema,
  sessionStatusSchema,
  restartSessionRuntimeRequestSchema,
  sessionPeerControlRequestSchema,
  transcriptPageQuerySchema,
  type AgentSettings,
  type ClearSessionEnvResponse,
  type MigrationPreflight,
  type PromptAnswerResponse,
  type Session,
  type SessionEnvResponse,
  type SessionPeersResponse,
  type SessionPeersStopResponse,
  peerMoveCancelRequestSchema,
  type PeerMoveCancelResponse,
  type PeerMoveNoteResponse,
  type SessionPortsResponse,
  type TranscriptPageQuery,
  type TranscriptPageResponse,
} from '@puddle/shared';
import type { PortScanner } from '../../ports/scanner.js';
import type { SessionService } from '../../sessions/service.js';
import type { PeerControl } from '../../peers/control.js';
import type { PeerMoves } from '../../peers/move.js';
import { ownerSessionPeers } from '../../peers/session-peers.js';
import {
  TranscriptServiceError,
  type TranscriptService,
  type TranscriptServiceErrorCode,
} from '../../sessions/transcript/service.js';
import { gitSummary } from '../../worktrees/inspect.js';
import { ApiError } from '../errors.js';
import { parseBody } from '../validate.js';

/**
 * Who asked for a create or Resume (peer agents X10, roadmap 3.3 rule 9): a
 * remote lease sets `remoteProfile`, a local or SSH one does not.
 */
export function leaseOrigin(c: Context): 'remote' | 'local' {
  return (c.var as { remoteProfile?: string }).remoteProfile !== undefined ? 'remote' : 'local';
}

const TRANSCRIPT_STATUS: Record<TranscriptServiceErrorCode, number> = {
  transcript_unsupported: 404,
  transcript_unavailable: 404,
  transcript_cursor_stale: 409,
  transcript_busy: 503,
  transcript_cursor_invalid: 400,
  transcript_invalid_request: 400,
};

/** The service's fixed wording under the status its code maps to. */
export function transcriptApiError(error: TranscriptServiceError): ApiError {
  return new ApiError(TRANSCRIPT_STATUS[error.code], error.code, error.message);
}

/**
 * The page query, parsed with the shared schema. A repeated or unknown key is
 * refused, so a client never takes a parameter the daemon ignored as applied.
 */
function transcriptQuery(raw: Record<string, string[]>): TranscriptPageQuery {
  const single: Record<string, string> = {};
  for (const [key, values] of Object.entries(raw)) {
    if (values.length !== 1)
      throw transcriptApiError(new TranscriptServiceError('transcript_invalid_request'));
    single[key] = values[0]!;
  }
  const parsed = transcriptPageQuerySchema.safeParse(single);
  if (!parsed.success)
    throw transcriptApiError(new TranscriptServiceError('transcript_invalid_request'));
  return parsed.data;
}

export function sessionRoutes(deps: {
  service: SessionService;
  scanner: PortScanner;
  transcripts: Pick<TranscriptService, 'page'>;
  /** The chats a chat started (fork 108, peer agents X12). Absent: the route answers 404. */
  peers?: Parameters<typeof ownerSessionPeers>[0] & { now?: () => number };
  /** Stop chats this chat started (fork 110, peer agents X14). Absent: the route answers 404. */
  peerControl?: Pick<PeerControl, 'ownerStop'>;
  /**
   * The owner's cancel of a chat's move (fork 117, peer agents X16) and his read
   * of its note (fork 118, X22). Absent: both routes answer 404.
   */
  peerMoves?: Pick<PeerMoves, 'cancel' | 'note'>;
}): Hono {
  return (
    new Hono()
      .get('/', (c) => {
        const project = c.req.query('project');
        const profile = c.req.query('profile');
        const statusRaw = c.req.query('status');
        const status =
          statusRaw !== undefined ? sessionStatusSchema.safeParse(statusRaw) : undefined;
        if (status && !status.success) {
          throw ApiError.badRequest('invalid_status', `unknown status '${statusRaw}'`);
        }
        const sessions = deps.service.list({
          project_id: project,
          profile_id: profile,
          status: status?.data,
        });
        return c.json(
          c.req.query('overview') === 'list' && !(c.var as { remoteProfile?: string }).remoteProfile
            ? withForkColumns(
                compactSessions(sessions),
                sessions,
                c.req.query(FORK_OVERVIEW_QUERY) === '1',
              )
            : sessions,
        );
      })
      .post('/', async (c) => {
        const body = await parseBody(c, createSessionRequestSchema);
        // Peer agents X10, rule 9: a chat created through a remote lease gets no caller grant.
        return c.json(
          await deps.service.create(body, undefined, undefined, undefined, {
            origin: leaseOrigin(c),
          }),
          201,
        );
      })
      .get('/:id', async (c) => {
        const session = deps.service.get(c.req.param('id'));
        // Computed on read, single-session GET only (SPEC §6/§8): too
        // expensive to run per row on the list endpoint.
        const git_summary = existsSync(session.worktree_path)
          ? await gitSummary(session.worktree_path, session.base_branch)
          : null;
        return c.json<Session>({ ...session, git_summary });
      })
      .patch('/:id', async (c) => {
        const body = await parseBody(c, patchSessionRequestSchema);
        return c.json(deps.service.rename(c.req.param('id'), body.title));
      })
      // The explicit Resume sends a continue message a failed switch kept (SPEC §5).
      // It is the owner's: it ends an unattended chat's mark (A7).
      .post('/:id/resume', async (c) =>
        c.json(
          await deps.service.resume(c.req.param('id'), {
            continuePending: true,
            byOwner: true,
            origin: leaseOrigin(c),
          }),
        ),
      )
      // The stored model and effort (SPEC §5 and §6, fork 64). PUT stores them and
      // never touches the agent: the next launch or resume passes them. Local/SSH
      // only: neither the connector nor profile access admits it.
      .get('/:id/agent-settings', (c) =>
        c.json<AgentSettings>(deps.service.agentSettings(c.req.param('id'))),
      )
      .put('/:id/agent-settings', async (c) => {
        const body = await parseBody(c, agentSettingsRequestSchema);
        return c.json<AgentSettings>(deps.service.updateAgentSettings(c.req.param('id'), body));
      })
      // The chat's own peer switch (SPEC §6, fork 105, peer agents X7). Stored only.
      // Local/SSH only: neither the connector nor profile access admits it.
      .put('/:id/peer-control', async (c) => {
        const body = await parseBody(c, sessionPeerControlRequestSchema);
        return c.json<Session>(deps.service.setPeerControl(c.req.param('id'), body.peer_control));
      })
      // The chats this chat started (SPEC §6, fork 108, peer agents X12), read
      // only when the owner opens the list. Local/SSH only: neither the
      // connector nor profile access admits it.
      .get('/:id/peers', (c) => {
        const peers = deps.peers;
        if (!peers) throw new ApiError(404, 'not_found', 'Peer chats are not available here');
        return c.json<SessionPeersResponse>(
          ownerSessionPeers(peers, c.req.param('id'), (peers.now ?? Date.now)()),
        );
      })
      // "Stop chats this chat started" (SPEC §6, fork 110, peer agents X14): one
      // exact stop per live chat below this one, `independent` ones included.
      // Local/SSH only, as above.
      .post('/:id/peers/stop', async (c) => {
        const control = deps.peerControl;
        if (!control) throw new ApiError(404, 'not_found', 'Peer chats are not available here');
        const id = c.req.param('id');
        deps.service.get(id); // 404 guard
        // Each stop checks the request's lease again at its dispatch.
        return c.json<SessionPeersStopResponse>(await control.ownerStop(id, requestAuthority(c)));
      })
      // The owner cancels a chat's pending move, or its waiting source stop
      // (SPEC §6, fork 117, peer agents X16). Local/SSH only, as above.
      .post('/:id/peer/move/cancel', async (c) => {
        const moves = deps.peerMoves;
        if (!moves) throw new ApiError(404, 'not_found', 'Peer moves are not available here');
        const id = c.req.param('id');
        deps.service.get(id); // 404 guard
        const body = await parseBody(c, peerMoveCancelRequestSchema);
        return c.json<PeerMoveCancelResponse>(moves.cancel(id, body.move_id));
      })
      // A move's note, read when the owner opens it under the move's marker
      // (SPEC §6, fork 118, peer agents X22). Local/SSH only, as above.
      .get('/:id/peer/move/:move/note', (c) => {
        const moves = deps.peerMoves;
        if (!moves) throw new ApiError(404, 'not_found', 'Peer moves are not available here');
        const id = c.req.param('id');
        deps.service.get(id); // 404 guard
        return c.json<PeerMoveNoteResponse>(moves.note(id, c.req.param('move')));
      })
      // The owner hands a chat he took over back to the chat that started it
      // (SPEC §6, fork 116, peer agents X17). Local/SSH only, as above.
      .post('/:id/peer/hand-back', (c) =>
        c.json<Session>(deps.service.handBackPeer(c.req.param('id'))),
      )
      .get('/:id/runtime', async (c) =>
        c.json(await deps.service.inspectRuntime(c.req.param('id'), requestAuthority(c))),
      )
      .post('/:id/runtime/restart', async (c) => {
        const body = await parseBody(c, restartSessionRuntimeRequestSchema);
        return c.json(
          await deps.service.restartRuntime(c.req.param('id'), body, requestAuthority(c)),
        );
      })
      .get('/:id/migrate/preflight', async (c) => {
        // fork 80: a named target adds whether its agent asks to trust the folder.
        // fork 86: with permissions=1 it adds whether the switch is refused for
        // turning skip-permissions off.
        const query = migrationPreflightQuerySchema.safeParse(c.req.query());
        if (!query.success)
          throw ApiError.badRequest(
            'invalid_query',
            'account_id must be a positive whole number, and permissions only 1',
          );
        return c.json<MigrationPreflight>(
          await deps.service.migrationPreflight(
            c.req.param('id'),
            requestAuthority(c),
            query.data.account_id,
            { permissions: query.data.permissions === '1' },
          ),
        );
      })
      .post('/:id/migrate', async (c) => {
        const body = await parseBody(c, migrateSessionRequestSchema);
        return c.json(
          // A switch by hand continues a turn a limit interrupted (SPEC §5).
          await deps.service.migrate(c.req.param('id'), body.account_id, requestAuthority(c), {
            expectedPreflight: body.expected_preflight,
            continueInterrupted: true,
          }),
        );
      })
      // Tier 2: returns the NEW session, not the one in the path (SPEC §5).
      .post('/:id/handoff', async (c) => {
        const body = await parseBody(c, handoffSessionRequestSchema);
        return c.json(await deps.service.handoff(c.req.param('id'), body.account_id));
      })
      .post('/:id/kill', async (c) =>
        // The owner's kill ends the chat as a caller too (peer agents X14, D17).
        c.json(
          await deps.service.kill(c.req.param('id'), requestAuthority(c), { endsCaller: true }),
        ),
      )
      // Archive is now a reversible hide with no options (SPEC §4) — the worktree
      // and conversation are kept, so there is nothing to confirm or force.
      .post('/:id/archive', async (c) =>
        c.json(await deps.service.archive(c.req.param('id'), requestAuthority(c))),
      )
      .post('/:id/unarchive', async (c) => c.json(await deps.service.unarchive(c.req.param('id'))))
      .get('/:id/ports', async (c) => {
        const id = c.req.param('id');
        deps.service.get(id); // 404 for an unknown session
        const ports = await deps.scanner.scan(id);
        return c.json<SessionPortsResponse>({ ports, scanned_at: new Date().toISOString() });
      })
      // Chat transcript pages (SPEC §5 and §6, fork 55), and a subagent's own
      // conversation with `agent` (fork 59). Local/SSH only: neither the
      // connector nor profile access admits it.
      .get('/:id/transcript', async (c) => {
        const query = transcriptQuery(c.req.queries());
        try {
          return c.json<TranscriptPageResponse>(
            await deps.transcripts.page(c.req.param('id'), query),
          );
        } catch (error) {
          throw error instanceof TranscriptServiceError ? transcriptApiError(error) : error;
        }
      })
      // Answer the open permission prompt (SPEC §5 and §6, fork 61). The runtime
      // owner types the dialog's digit only after its own screen check. Local/SSH
      // only: neither the connector nor profile access admits it.
      .post('/:id/prompt/answer', async (c) => {
        const body = await parseBody(c, promptAnswerRequestSchema);
        return c.json<PromptAnswerResponse>(
          await deps.service.answerPrompt(c.req.param('id'), body, requestAuthority(c)),
        );
      })
      .get('/:id/env', (c) =>
        c.json<SessionEnvResponse>(deps.service.capturedEnv(c.req.param('id'))),
      )
      .delete('/:id/env', async (c) =>
        c.json<ClearSessionEnvResponse>(
          await deps.service.clearCapturedEnv(c.req.param('id'), requestAuthority(c)),
        ),
      )
  );
}
