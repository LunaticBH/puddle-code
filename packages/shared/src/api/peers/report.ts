import { z } from 'zod';
import { isoTimestamp } from '../common.js';
import { peerChatSchema } from './read.js';
import { peerRequestIdSchema } from './start.js';

/**
 * Report (application 28.101, peer agents X15, roadmap 3.3 and 3.11):
 * `POST /agent-peer/report` keeps one bounded note from a chat a peer started
 * for its own caller, which reads it in `GET /agent-peer/chats/:id`. The right
 * to report follows provenance, not scope: any chat with a `peer_links` row of
 * kind `child` or `move` that names a caller may report, in either scope. The
 * body is exactly what helper 1 sends, and strict.
 */

export const PEER_REPORT_LIMITS = {
  /** UTF-8 bytes of a report after normalising (roadmap 3.6). */
  reportBytes: 16_384,
} as const;

/**
 * The message of a report's own `not_permitted`, from a chat no peer started.
 * The code's default copy is the scope refusal's, which would tell such a chat,
 * the owner's own included, that it may run nothing but whoami, guide and
 * report. The error body keeps its shape: only the text differs.
 */
export const PEER_REPORT_NOT_PERMITTED = 'Only a chat that another chat started can send a report.';

export const peerReportRequestSchema = z.strictObject({
  request_id: peerRequestIdSchema,
  /** Normalised and checked by the daemon, as a prompt is. */
  text: z.string().min(1),
});
export type PeerReportRequest = z.infer<typeof peerReportRequestSchema>;

/** The kept report's size and time. The text itself is never echoed. */
export const peerReportResponseSchema = z.strictObject({
  /** The reporting chat. */
  chat_id: z.uuid(),
  reported: z.literal(true),
  report_bytes: z.number().int().min(1).max(PEER_REPORT_LIMITS.reportBytes),
  reported_at: isoTimestamp,
});
export type PeerReportResponse = z.infer<typeof peerReportResponseSchema>;

/**
 * `GET /agent-peer/chats/:id`: one of the caller's children, as `chats` lists
 * it, with its last report when it sent one (28.101). The helper prints the
 * report fenced.
 */
export const peerChatStatusResponseSchema = peerChatSchema.extend({
  report: z.string().max(PEER_REPORT_LIMITS.reportBytes).optional(),
});
export type PeerChatStatusResponse = z.infer<typeof peerChatStatusResponseSchema>;
