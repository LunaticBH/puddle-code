import { z } from 'zod';
import {
  agentEffortSchema,
  agentLaunchOptionsSchema,
  agentModelSchema,
} from '../agents/launch-options.js';
import { sessionStatusSchema } from '../agents/sessions.js';
import { isoTimestamp, rowId } from '../common.js';
import { PEER_LIMIT_KEYS, type PeerLimitKey } from '../profiles.js';
import { PEER_HELPER_VERSION } from '../../runtime/capabilities.js';

/**
 * The agent peer routes (application 28.106, peer agents X11, SPEC §6 "Agent
 * peer routes"): local routes outside `/api`, read with a peer grant's token
 * (X10) and nothing else, called by the pinned peer helper
 * (`daemon/src/peers/helper/puddle-peer.mjs`). This module holds what every
 * route shares (the two headers, the helper numbers this daemon serves and
 * the error codes) and the shapes of the read verbs: the probe, `whoami`,
 * `guide`, `peers` (the helper's `list`) and `chats`. Later packages add the
 * shapes of the verbs that change something.
 *
 * Every reply is strict, so a test pins exactly what a model is shown. The
 * helper prints the fields it gets and ignores those it does not know, so a
 * later minor may add fields.
 */

/** The application minor the peer routes arrived in. */
export const PEER_ROUTES_FEATURE = { major: 28, minor: 106 } as const;

/**
 * The application minor of `peer_prompt_unsent` and the chat record's
 * `unsent_prompt` (peer agents X46).
 */
export const PEER_PROMPT_UNSENT_FEATURE = { major: 28, minor: 114 } as const;

/** Sent by the helper on every request, with its own number. */
export const PEER_HELPER_HEADER = 'Puddle-Peer-Helper';

/**
 * Set to the grant's reply key on every reply sent after the token was
 * accepted, success or error, and on no other reply, so the helper knows the
 * reply came from the daemon that wrote its route file.
 */
export const PEER_REPLY_HEADER = 'Puddle-Peer-Reply';

/**
 * The helper numbers this daemon serves. Others get 409 `helper_outdated`.
 * A chat keeps the helper it pinned until it restarts, so older helpers stay
 * served. Helper 2 (X15) differs from 1 only in sending `report` from `caller`
 * scope, and helper 3 (X39) from 2 only in printing an action line after a
 * failed ask with a reason. Helper 4 (X46) differs from 3 only in its
 * `not_acknowledged` advice and an action line after `peer_prompt_unsent`.
 * Helper 5 (X47) differs from 4 only in an action line for `permission_needed`.
 */
export const PEER_SERVED_HELPERS: readonly number[] = Object.freeze([
  1,
  2,
  3,
  4,
  PEER_HELPER_VERSION,
]);

export const PEER_ROUTE_LIMITS = {
  /** Bytes of a POST or PUT body. */
  bodyBytes: 98_304,
  /** Children in one `chats` reply, newest first. */
  chats: 100,
  /** Accounts in one `peers` reply: more than a profile holds in practice. */
  accounts: 200,
  /** An archived child stays in `chats` this long after its last change. */
  recentMs: 24 * 60 * 60 * 1000,
} as const;

/** The sentence `peers` and the guide show for an account with no note (roadmap 3.9). */
export const PEER_NO_NOTE =
  'The owner has not said what this account is for. For a second opinion prefer another provider.';

export const PEER_ROUTE_ERROR_CODES = [
  'not_set_up',
  'forbidden_host',
  'forbidden_origin',
  'not_found',
  'helper_outdated',
  'not_permitted',
  'invalid_request',
  'request_too_large',
  'host_maintenance',
  'rate_limited',
  'grant_changed',
  'peer_control_off',
  'unknown_chat',
  'internal',
  // Start (28.108, X12).
  'request_conflict',
  'account_unavailable',
  'account_logged_out',
  'account_peer_off',
  'account_limited',
  'effort_unsupported',
  'launch_options_unsupported',
  'model_refused',
  'folder_trust_required',
  'peer_not_askable',
  'depth_exceeded',
  'children_exceeded',
  'profile_peers_exceeded',
  'worktree_writer_busy',
  'budget_exhausted',
  'start_rate_exceeded',
  'start_failed',
  // Asks (28.109, X13).
  'unknown_ask',
  'unknown_request',
  'peer_busy',
  'asks_exceeded',
  'peer_off',
  'owner_took_over',
  'prompt_too_large',
  'prompt_control_bytes',
  'deadline_too_long',
  'results_full',
  'waiting_owner',
  'uncertain',
  // Relay and report (28.111, X15).
  'reply_too_large',
  'reply_unavailable',
  'report_too_large',
  // A child that holds an unsent prompt (28.114, X46).
  'peer_prompt_unsent',
  // Move (28.117, X16).
  'same_chat',
  'move_pending',
  'stop_source_unsupported',
] as const;
export type PeerRouteErrorCode = (typeof PEER_ROUTE_ERROR_CODES)[number];

type PeerRouteErrorEntry = Readonly<{
  status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 500 | 503;
  message: string;
}>;

const entry = (status: PeerRouteErrorEntry['status'], message: string) =>
  Object.freeze({ status, message });

/** Each code's status and copy. The routes answer from this record alone. */
export const PEER_ROUTE_ERRORS: Readonly<Record<PeerRouteErrorCode, PeerRouteErrorEntry>> =
  Object.freeze({
    not_set_up: entry(
      401,
      'Peers are not set up in this chat. They work only in chats Puddle starts, while the owner has them on.',
    ),
    forbidden_host: entry(403, 'requests must address localhost'),
    forbidden_origin: entry(403, 'Browser requests are not accepted here.'),
    not_found: entry(404, 'No such route.'),
    helper_outdated: entry(
      409,
      'This chat started before Puddle was updated. Ask the owner to restart it.',
    ),
    not_permitted: entry(
      403,
      'This chat was started by another chat. It may only run whoami, guide and report.',
    ),
    invalid_request: entry(400, 'The request is not valid.'),
    request_too_large: entry(413, 'The request is too large.'),
    host_maintenance: entry(503, 'Puddle is pausing requests for maintenance. Try again shortly.'),
    rate_limited: entry(429, 'Too many requests at once. Wait the seconds given, then try again.'),
    grant_changed: entry(
      409,
      'The grant changed while the request ran. Observe the request id. Do not send it again.',
    ),
    peer_control_off: entry(409, 'The owner has turned peers off. Do not retry.'),
    unknown_chat: entry(404, 'No such chat.'),
    internal: entry(500, 'Something went wrong. Try again.'),
    request_conflict: entry(
      409,
      'That request id was used for another request. Use a new id, or observe the old one.',
    ),
    account_unavailable: entry(409, 'No such account. Run list to see the accounts you may start.'),
    account_logged_out: entry(409, 'That account is signed out. Pick another account.'),
    account_peer_off: entry(409, 'The owner does not let peers start chats on that account.'),
    account_limited: entry(409, 'That account is at its usage limit. Pick another account.'),
    effort_unsupported: entry(
      400,
      'That account cannot take that effort. Run list and pick a listed one.',
    ),
    launch_options_unsupported: entry(
      400,
      'That account cannot take a model or effort here. Leave them out or pick another account.',
    ),
    model_refused: entry(409, 'The agent refused that model. Run list and pick a listed one.'),
    folder_trust_required: entry(
      409,
      'Open a chat on that account in this folder once and answer its trust question.',
    ),
    peer_not_askable: entry(
      409,
      'That chat cannot take exact asks, now or ever. Nothing was sent. Pick another account or start a new peer.',
    ),
    depth_exceeded: entry(409, 'You reached the depth the owner set. Do the work yourself.'),
    children_exceeded: entry(
      409,
      'You reached the number of peers the owner set. Stop or reuse one.',
    ),
    profile_peers_exceeded: entry(
      409,
      'The owner set a limit on live peer chats and it is reached. Stop or reuse one.',
    ),
    worktree_writer_busy: entry(409, 'Another peer is already writing in this folder.'),
    budget_exhausted: entry(
      429,
      'You reached a daily limit the owner set. Stop starting work and finish with what you have.',
    ),
    start_rate_exceeded: entry(
      429,
      'You reached a start rate the owner set. Wait the seconds given.',
    ),
    start_failed: entry(409, 'The peer did not start. Tell the owner.'),
    unknown_ask: entry(404, 'No such ask.'),
    unknown_request: entry(404, 'No such request.'),
    peer_busy: entry(409, 'That chat already has an open ask. Wait for it first.'),
    asks_exceeded: entry(409, 'You reached the open asks the owner set. Wait for one to end.'),
    peer_off: entry(409, 'The owner turned peer control off for that chat. Do not retry.'),
    owner_took_over: entry(409, 'The owner took that chat over. Do not ask it again.'),
    prompt_too_large: entry(413, 'The prompt is over 60 KiB. Shorten it.'),
    prompt_control_bytes: entry(
      400,
      'The prompt holds control characters. Send plain text with tabs and newlines only.',
    ),
    deadline_too_long: entry(
      400,
      'That deadline is longer than the owner allows. Use a shorter one.',
    ),
    results_full: entry(
      409,
      'The chat has too many unread replies. Read or acknowledge them, then ask again.',
    ),
    waiting_owner: entry(
      409,
      'The peer probably waits on its owner. Nothing was sent. Tell the owner and wait.',
    ),
    uncertain: entry(
      409,
      'Puddle does not know whether the cancel arrived. Run wait to see the ask.',
    ),
    reply_too_large: entry(
      413,
      'The reply and the instruction are over 56 KiB together. Shorten the instruction, or ask the peer for a shorter answer.',
    ),
    reply_unavailable: entry(
      409,
      'That ask has no reply to pass on. Wait for it to complete, then relay it.',
    ),
    report_too_large: entry(413, 'The report is over 16 KiB. Shorten it.'),
    peer_prompt_unsent: entry(
      409,
      'That chat holds a prompt Puddle pasted that was never sent. Nothing was sent. Do not ask it again. Tell the owner.',
    ),
    same_chat: entry(409, 'A chat cannot move to its own account. Pick another account.'),
    move_pending: entry(409, 'A move of that chat is already waiting. Let it run.'),
    stop_source_unsupported: entry(
      409,
      'This move keeps the same chat, which stops anyway. Leave out --stop-source.',
    ),
  });

export const peerRouteErrorSchema = z.strictObject({
  error: z.strictObject({
    code: z.string().regex(/^[a-z_]{1,64}$/),
    message: z.string().max(500),
  }),
  /** Only on 409 `grant_changed`: the id of the request whose work ran. */
  request_id: z.string().optional(),
});
export type PeerRouteError = z.infer<typeof peerRouteErrorSchema>;

/** `GET /agent-peer`: the probe. It costs no work and names the helper numbers served. */
export const peerProbeResponseSchema = z.strictObject({
  helpers: z.array(z.number().int().positive()).min(1),
});
export type PeerProbeResponse = z.infer<typeof peerProbeResponseSchema>;

/** One limit the owner may set (3.6): null when unset, which means no limit. */
export const peerLimitStateSchema = z.strictObject({
  limit: z.number().int().positive().nullable(),
  /**
   * What is left of a set limit now. Absent when the limit is unset or not
   * counted yet, never null: the helper prints null as "none", which a model
   * would read as nothing left.
   */
  left: z.number().int().nonnegative().optional(),
});
export type PeerLimitState = z.infer<typeof peerLimitStateSchema>;

const limitsShape = Object.fromEntries(
  PEER_LIMIT_KEYS.map((key) => [key, peerLimitStateSchema]),
) as { [K in PeerLimitKey]: typeof peerLimitStateSchema };

export const peerScopeSchema = z.enum(['caller', 'child']);

/** `GET /agent-peer/whoami`: the calling chat, its scope and the owner's limits. */
export const peerWhoamiResponseSchema = z.strictObject({
  chat_id: z.uuid(),
  title: z.string().nullable(),
  account: z.string().nullable(),
  account_id: rowId.nullable(),
  provider: z.string().nullable(),
  model: agentModelSchema.nullable(),
  effort: agentEffortSchema.nullable(),
  depth: z.number().int().nonnegative(),
  scope: peerScopeSchema,
  limits: z.strictObject(limitsShape),
  /** Asks this chat has open (X13). */
  open_asks: z.number().int().nonnegative(),
});
export type PeerWhoamiResponse = z.infer<typeof peerWhoamiResponseSchema>;

/** `GET /agent-peer/guide`: the guide with its live part filled (X27). */
export const peerGuideResponseSchema = z.strictObject({ guide: z.string() });
export type PeerGuideResponse = z.infer<typeof peerGuideResponseSchema>;

/** `GET /agent-peer/peers?provider=&all=1`. */
export const peerListQuerySchema = z.strictObject({
  provider: z
    .string()
    .regex(/^[a-z0-9-]{1,64}$/)
    .optional(),
  all: z.literal('1').optional(),
});
export type PeerListQuery = z.infer<typeof peerListQuerySchema>;

/** Why an account cannot be started now. */
export const PEER_START_REASONS = [
  'account_peer_off',
  'account_logged_out',
  'account_limited',
  'agent_unavailable',
] as const;

/**
 * What Puddle knows of an account's usage limit, from existing reads only:
 * `limited` when a live chat of the account shows its limit (`chat`) or its
 * fullest cached usage window reads 95 per cent or more (`usage`), `clear`
 * when that window reads less, `unknown` when there is no reading.
 */
export const peerLimitReadingSchema = z.strictObject({
  state: z.enum(['limited', 'clear', 'unknown']),
  source: z.enum(['chat', 'usage']).nullable(),
  used_percentage: z.number().min(0).nullable(),
  /** When the usage reading was taken, or null. */
  read_at: isoTimestamp.nullable(),
});
export type PeerLimitReading = z.infer<typeof peerLimitReadingSchema>;

export const peerAccountSchema = z.strictObject({
  id: rowId,
  account: z.string(),
  provider: z.string(),
  provider_name: z.string(),
  logged_in: z.boolean(),
  startable: z.boolean(),
  reason: z.enum(PEER_START_REASONS).nullable(),
  /** Its chats can take exact asks. */
  askable: z.boolean(),
  modes: z.array(z.enum(['interactive', 'headless'])).min(1),
  /**
   * The adapter's catalogue, or `any` when it lists none and any model name
   * goes. Never null, which the helper would print as "none".
   */
  models: z.union([agentLaunchOptionsSchema.shape.models, z.literal('any')]),
  efforts: z.array(agentEffortSchema),
  limit: peerLimitReadingSchema,
  /** The owner's note, or `PEER_NO_NOTE` when he wrote none. */
  note: z.string(),
  note_set: z.boolean(),
  same_account_as_you: z.boolean(),
});
export type PeerAccount = z.infer<typeof peerAccountSchema>;

export const peerListResponseSchema = z.strictObject({
  accounts: z.array(peerAccountSchema).max(PEER_ROUTE_LIMITS.accounts),
  /** Accounts left out because they cannot be started now. `all=1` shows them. */
  hidden: z.number().int().nonnegative(),
});
export type PeerListResponse = z.infer<typeof peerListResponseSchema>;

export const peerChatSchema = z.strictObject({
  chat_id: z.uuid(),
  title: z.string().nullable(),
  account: z.string().nullable(),
  account_id: rowId.nullable(),
  provider: z.string().nullable(),
  model: agentModelSchema.nullable(),
  effort: agentEffortSchema.nullable(),
  status: sessionStatusSchema,
  access: z.enum(['read', 'write']),
  lifetime: z.enum(['caller', 'independent', 'one_shot']),
  /** The id of the open ask on this chat, else null (X13). */
  open_ask: z.string().nullable(),
  last_report_at: isoTimestamp.nullable(),
  owner_took_over: z.boolean(),
  /**
   * 28.114 (X46, D36): present and true only while the chat holds a prompt
   * Puddle pasted and never saw sent: its last sent ask on this runtime failed
   * `not_acknowledged` and its control has not been ready since. An ask then
   * answers 409 `peer_prompt_unsent`. Absent otherwise, never false.
   */
  unsent_prompt: z.literal(true).optional(),
});
export type PeerChat = z.infer<typeof peerChatSchema>;

/** `GET /agent-peer/chats`: the caller's live children and those archived in the last day. */
export const peerChatsResponseSchema = z.strictObject({
  chats: z.array(peerChatSchema).max(PEER_ROUTE_LIMITS.chats),
  /** More children exist than the reply holds. */
  more: z.boolean(),
});
export type PeerChatsResponse = z.infer<typeof peerChatsResponseSchema>;
