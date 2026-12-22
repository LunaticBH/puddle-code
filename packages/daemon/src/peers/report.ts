/**
 * Report (peer agents X15, roadmap 3.3 and 3.11): a chat a peer started keeps
 * one bounded note for its own caller, which reads it in the chat's status.
 *
 * The right follows provenance, not scope: the reporting chat needs a
 * `peer_links` row of kind `child` or `move` that names a caller in its own
 * profile, in either scope. Any other chat gets `not_permitted` with its own
 * message, `PEER_REPORT_NOT_PERMITTED`, since the code's default copy is the
 * scope refusal's and would be untrue for the owner's own chat. Checks run in
 * this order and a refusal writes nothing: peer control, provenance, the
 * text, normalised as a prompt is and at most 16 KiB (`report_too_large`),
 * then a repeated request id (the first answer, or `request_conflict`).
 * The report replaces the one before on the link row, and the caller's chat
 * gets the event `peer_report` with the chat id and the size only.
 *
 * Request ids share the caller's key space with asks, cancels, starts, sets
 * and stops. Like sets and stops (X14), a report's request id is kept in
 * memory, the newest 4096, for as long as the daemon runs.
 */
import { createHash } from 'node:crypto';
import {
  PEER_REPORT_LIMITS,
  PEER_REPORT_NOT_PERMITTED,
  type PeerObserveResponse,
  type PeerReportRequest,
  type PeerReportResponse,
} from '@puddle/shared';
import type { EventStore } from '../db/stores/events.js';
import type { PeerLinkStore } from '../db/stores/peer-links.js';
import type { ProfileStore } from '../db/stores/profiles.js';
import { PeerRouteError } from '../http/routes/agent-peer/guard.js';
import type { PeerAskCaller, PeerAsks } from './asks.js';
import { normalisePeerText } from './prompt-text.js';

/** Report request ids kept, oldest dropped first. */
export const PEER_REPORT_REQUESTS = 4096;

export interface PeerReportDeps {
  profiles: Pick<ProfileStore, 'getSettings'>;
  links: Pick<PeerLinkStore, 'get' | 'byRequest' | 'setReport'>;
  events: Pick<EventStore, 'record'>;
  asks: Pick<PeerAsks, 'requestTaken' | 'attachControl'>;
  /** Injected by tests, which never read the real clock. */
  now?: () => number;
}

interface Kept {
  profileId: string;
  digest: string;
  answer: PeerReportResponse;
}

export class PeerReports {
  private readonly now: () => number;
  private readonly requests = new Map<string, Kept>();

  constructor(private readonly deps: PeerReportDeps) {
    this.now = deps.now ?? Date.now;
    deps.asks.attachControl({
      taken: (callerSessionId, requestId) =>
        this.requests.has(this.key(callerSessionId, requestId)),
      observe: (caller, requestId) => this.observe(caller, requestId),
    });
  }

  private key(callerSessionId: string, requestId: string): string {
    return `${callerSessionId}\u0000${requestId}`;
  }

  report(caller: PeerAskCaller, body: PeerReportRequest): PeerReportResponse {
    const { deps } = this;
    if (deps.profiles.getSettings(caller.profileId).peerControl !== true)
      throw new PeerRouteError('peer_control_off');
    const link = deps.links.get(caller.sessionId);
    if (
      link === null ||
      (link.kind !== 'child' && link.kind !== 'move') ||
      link.caller_session_id === null ||
      link.profile_id !== caller.profileId
    )
      throw new PeerRouteError('not_permitted', undefined, PEER_REPORT_NOT_PERMITTED);
    const key = this.key(caller.sessionId, body.request_id);
    const text = normalisePeerText(body.text, PEER_REPORT_LIMITS.reportBytes, 'report_too_large');
    const digest = createHash('sha256').update(text).digest('hex');
    const kept = this.requests.get(key);
    if (kept !== undefined) {
      if (kept.digest !== digest || kept.profileId !== caller.profileId)
        throw new PeerRouteError('request_conflict');
      return kept.answer;
    }
    if (
      deps.asks.requestTaken(caller.sessionId, body.request_id) ||
      deps.links.byRequest(caller.sessionId, body.request_id) !== null
    )
      throw new PeerRouteError('request_conflict');
    const at = new Date(this.now());
    if (!deps.links.setReport(caller.sessionId, text, at))
      throw new PeerRouteError('not_permitted', undefined, PEER_REPORT_NOT_PERMITTED);
    const answer: PeerReportResponse = {
      chat_id: caller.sessionId,
      reported: true,
      report_bytes: Buffer.byteLength(text, 'utf8'),
      reported_at: at.toISOString(),
    };
    this.requests.set(key, { profileId: caller.profileId, digest, answer });
    while (this.requests.size > PEER_REPORT_REQUESTS) {
      const oldest = this.requests.keys().next().value;
      if (oldest === undefined) break;
      this.requests.delete(oldest);
    }
    try {
      deps.events.record(link.caller_session_id, 'peer_report', {
        chat_id: caller.sessionId,
        report_bytes: answer.report_bytes,
      });
    } catch {
      // The link row is the record. A lost event changes no outcome.
    }
    return answer;
  }

  private observe(caller: PeerAskCaller, requestId: string): PeerObserveResponse | null {
    const kept = this.requests.get(this.key(caller.sessionId, requestId));
    if (kept === undefined || kept.profileId !== caller.profileId) return null;
    return { request_id: requestId, kind: 'report', report: kept.answer };
  }
}
