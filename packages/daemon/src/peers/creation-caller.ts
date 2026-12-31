import { runtimeIdentitySchema, type RuntimeIdentity } from '@puddle/shared';
import type {
  PeerAccess,
  PeerChildPattern,
  PeerLifetime,
  PeerLinkStore,
} from '../db/stores/peer-links.js';
import type { SessionCreationCaller } from '../sessions/creation/caller.js';

interface Common {
  profileId: string;
  access: PeerAccess;
  lifetime: PeerLifetime;
  /** The digest of the request body, 64 hex. It is also the caller's launch identity. */
  intentDigest: string;
}

/**
 * A child of `callerSessionId`, with the request id that caller sent, or a
 * continuation (hand over) of `sourceSessionId`. A move's request id lives in
 * `peer_moves` (X16), never in its `peer_links` row.
 */
export type PeerCreationIntent =
  | (Common & {
      kind: 'child';
      callerSessionId: string;
      pattern: PeerChildPattern;
      requestId: string;
    })
  | (Common & { kind: 'move'; sourceSessionId: string });

export interface PeerCreationOptions {
  /** Authority recheck of the start or move, run before the row is written. */
  check?: () => void;
  now?: () => Date;
}

/**
 * The session creation caller of a peer start or hand-over move (peer agents
 * X8, roadmap 3.8). `SessionStore.create` runs `record` inside the session
 * insert transaction, so the chat and its `peer_links` row commit together
 * or not at all. `bind` admits only a runtime of that placement and profile.
 */
export function peerCreationCaller(
  links: PeerLinkStore,
  intent: PeerCreationIntent,
  options: PeerCreationOptions = {},
): SessionCreationCaller {
  if (!/^[a-f0-9]{64}$/.test(intent.intentDigest))
    throw new Error('Peer creation intent digest must be 64 hex characters');
  const check = options.check ?? (() => {});
  const now = options.now ?? (() => new Date());
  let recorded: string | null = null;
  let bound: RuntimeIdentity | null = null;
  const linked = (sessionId: string) => {
    const link = links.get(sessionId);
    return link?.profile_id === intent.profileId && link.intent_digest === intent.intentDigest;
  };
  return {
    identity: intent.intentDigest,
    check,
    // After asynchronous memory admission: the same authority and the same
    // bound runtime of the recorded chat, or nothing is dispatched.
    checkDispatch(input: RuntimeIdentity) {
      check();
      const identity = runtimeIdentitySchema.parse(input);
      if (
        bound === null ||
        identity.runtime_id !== bound.runtime_id ||
        identity.incarnation !== bound.incarnation ||
        identity.launch_id !== bound.launch_id ||
        identity.session_id !== recorded ||
        !linked(identity.session_id)
      )
        throw new Error('Bound peer runtime changed before dispatch');
    },
    record(sessionId) {
      check();
      if (recorded !== null) throw new Error('Peer creation caller already recorded a chat');
      const common = {
        session_id: sessionId,
        profile_id: intent.profileId,
        access: intent.access,
        lifetime: intent.lifetime,
        intent_digest: intent.intentDigest,
        created_at: now(),
      };
      links.insert(
        intent.kind === 'child'
          ? {
              ...common,
              kind: 'child',
              caller_session_id: intent.callerSessionId,
              pattern: intent.pattern,
              request_id: intent.requestId,
            }
          : { ...common, kind: 'move', source_session_id: intent.sourceSessionId },
      );
      recorded = sessionId;
    },
    bind(input: RuntimeIdentity) {
      check();
      const identity = runtimeIdentitySchema.parse(input);
      if (
        identity.session_id !== recorded ||
        identity.profile_id !== intent.profileId ||
        !linked(identity.session_id)
      )
        throw new Error('Peer runtime differs from its recorded placement');
      bound = identity;
    },
  };
}
