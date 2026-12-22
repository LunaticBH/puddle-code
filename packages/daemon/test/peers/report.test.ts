/**
 * Report (peer agents X15, roadmap 3.3 and 3.11). A chat a peer started keeps
 * one bounded note for its own caller, which reads it in the chat's status.
 * The right follows provenance, not scope: a `peer_links` row of kind `child`
 * or `move` that names a caller, in either scope. A `child` scope still
 * reaches nothing else. Every refusal writes nothing.
 *
 * Nothing here waits on the real clock or starts a process.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PEER_REPORT_NOT_PERMITTED,
  PEER_ROUTE_ERRORS,
  peerChatStatusResponseSchema,
  peerReportResponseSchema,
} from '@puddle/shared';
import { peerAskWorld, type PeerAskWorld } from '../helpers/peer-ask-world.js';

const PORT = 40_545;
let world: PeerAskWorld | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
});

function setup() {
  const x = peerAskWorld(PORT);
  world = x;
  const me = x.chat(x.root);
  const kid = x.child(me);
  return { x, me, kid };
}

const rid = () => randomUUID().replace(/-/g, '').slice(0, 24);

async function json(response: Response) {
  return (await response.json()) as Record<string, unknown>;
}

function report(x: PeerAskWorld, token: string, text: string, requestId = rid()) {
  return x.call('POST', '/report', token, { request_id: requestId, text });
}

async function scopeOf(x: PeerAskWorld, token: string) {
  return (await json(await x.call('GET', '/whoami', token))).scope;
}

describe('who may report', () => {
  it('lets a chat a peer started report in caller scope, and its caller read it', async () => {
    const { x, me, kid } = setup();
    const kidToken = await x.tokenOf(kid.id);
    expect(await scopeOf(x, kidToken)).toBe('caller');
    const sent = await report(x, kidToken, 'Half done.\r\nTests next.');
    expect(sent.status).toBe(200);
    const answer = peerReportResponseSchema.parse(await sent.json());
    expect(answer).toEqual({
      chat_id: kid.id,
      reported: true,
      report_bytes: 22,
      reported_at: new Date(x.now()).toISOString(),
    });
    expect(x.links.get(kid.id)).toMatchObject({
      report: 'Half done.\nTests next.',
      report_at: answer.reported_at,
    });
    const status = peerChatStatusResponseSchema.parse(
      await json(await x.call('GET', `/chats/${kid.id}`, await x.tokenOf(me))),
    );
    expect(status).toMatchObject({
      chat_id: kid.id,
      report: 'Half done.\nTests next.',
      last_report_at: answer.reported_at,
    });
    // The event on the caller holds the size only.
    const events = x.db
      .prepare("SELECT session_id, payload FROM events WHERE type = 'peer_report'")
      .all() as Array<{ session_id: string; payload: string }>;
    expect(events).toHaveLength(1);
    expect(events[0]!.session_id).toBe(me);
    expect(JSON.parse(events[0]!.payload)).toEqual({ chat_id: kid.id, report_bytes: 22 });
  });

  it('lets a chat in child scope report, and keeps only the last report', async () => {
    const { x } = setup();
    // At the depth the owner set, a chat holds a `child` grant.
    x.profiles.patchSettings(x.profile.id, { peerLimits: { maxDepth: 1 } });
    const kid = x.child(x.root);
    const kidToken = await x.tokenOf(kid.id);
    expect(await scopeOf(x, kidToken)).toBe('child');
    expect((await report(x, kidToken, 'First.')).status).toBe(200);
    expect((await report(x, kidToken, 'Second.')).status).toBe(200);
    const status = await json(await x.call('GET', `/chats/${kid.id}`, await x.tokenOf(x.root)));
    expect(status.report).toBe('Second.');
  });

  it('refuses a chat with no peer_links row with not_permitted, writing nothing', async () => {
    const { x, me } = setup();
    const token = await x.tokenOf(me);
    const rootToken = await x.tokenOf(x.root);
    // `me` was started by the root: the root itself has no row.
    const before = x.written();
    const refused = await report(x, rootToken, 'Hello.');
    expect(refused.status).toBe(403);
    // Its own wording: the root may run every caller verb, so the scope
    // refusal's text, which says the chat was started by another, is wrong here.
    expect((await json(refused)).error).toEqual({
      code: 'not_permitted',
      message: PEER_REPORT_NOT_PERMITTED,
    });
    expect(PEER_REPORT_NOT_PERMITTED).not.toBe(PEER_ROUTE_ERRORS.not_permitted.message);
    expect(x.written()).toEqual(before);
    // A chat a peer started may report: the same call from `me` is kept.
    expect((await report(x, token, 'Hello.')).status).toBe(200);
  });

  it('refuses an adopted chat and a continuation with no caller, and takes one with a caller', async () => {
    const { x, me } = setup();
    // The adopt and move routes come later, so these rows are written by hand.
    const row = (kind: 'adopted' | 'move', caller: string | null) => {
      const id = x.chat();
      x.db
        .prepare(
          `INSERT INTO peer_links (session_id, profile_id, caller_session_id, root_session_id,
          depth, kind, pattern, access, lifetime, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'read', 'caller', ?)`,
        )
        .run(
          id,
          x.profile.id,
          caller,
          // A continuation of the owner's own chat keeps its root, at depth 0.
          x.root,
          caller === null ? 0 : 2,
          kind,
          kind,
          new Date(x.now()).toISOString(),
        );
      return id;
    };
    const adopted = row('adopted', me);
    const orphan = row('move', null);
    const moved = row('move', me);
    const before = x.written();
    for (const id of [adopted, orphan]) {
      const refused = await report(x, await x.tokenOf(id), 'Hello.');
      expect((await json(refused)).error, id).toMatchObject({ code: 'not_permitted' });
    }
    expect(x.written()).toEqual(before);
    expect((await report(x, await x.tokenOf(moved), 'Hello.')).status).toBe(200);
    expect(x.links.get(moved)?.report).toBe('Hello.');
  });

  it('lets a child scope do nothing but whoami, guide and report', async () => {
    const { x, me, kid } = setup();
    x.profiles.patchSettings(x.profile.id, { peerLimits: { maxDepth: 1 } });
    const kidToken = await x.tokenOf(kid.id);
    expect(await scopeOf(x, kidToken)).toBe('child');
    const before = x.written();
    const ask = randomUUID();
    const refused: Array<[string, string, unknown?]> = [
      ['GET', '/peers'],
      ['GET', '/chats'],
      ['GET', `/chats/${me}`],
      ['GET', '/asks'],
      ['GET', `/asks/${ask}`],
      ['GET', `/requests/${rid()}`],
      ['POST', '/chats', { request_id: rid(), account: 'fixture' }],
      ['POST', `/chats/${me}/asks`, { request_id: rid(), prompt: 'Go.' }],
      ['POST', `/asks/${ask}/cancel`, { request_id: rid() }],
      ['POST', `/asks/${ask}/ack`, { request_id: rid() }],
      ['POST', '/relays', { request_id: rid(), ask_id: ask, chat_id: me, instruction: 'Go.' }],
      ['PUT', `/chats/${me}/settings`, { request_id: rid(), model: 'x' }],
      ['POST', `/chats/${me}/stop`, { request_id: rid() }],
      ['POST', '/chats/stop', { request_id: rid() }],
    ];
    for (const [method, path, body] of refused) {
      const response = await x.call(method as 'GET' | 'POST' | 'PUT', path, kidToken, body);
      expect(response.status, `${method} ${path}`).toBe(403);
      expect((await json(response)).error, path).toMatchObject({ code: 'not_permitted' });
    }
    expect(x.written()).toEqual(before);
    for (const path of ['', '/whoami', '/guide'])
      expect((await x.call('GET', path, kidToken)).status, path).toBe(200);
  });
});

describe('the report itself', () => {
  it('refuses a report over 16 KiB, writing nothing, and takes exactly 16 KiB', async () => {
    const { x, kid } = setup();
    const kidToken = await x.tokenOf(kid.id);
    const before = x.written();
    const refused = await report(x, kidToken, 'r'.repeat(16_385));
    expect(refused.status).toBe(413);
    expect((await json(refused)).error).toEqual({
      code: 'report_too_large',
      message: PEER_ROUTE_ERRORS.report_too_large.message,
    });
    expect(x.written()).toEqual(before);
    expect(x.links.get(kid.id)?.report).toBeNull();
    // Counted in UTF-8 bytes: 5,462 three-byte characters are over.
    expect((await report(x, kidToken, '\u20ac'.repeat(5_462))).status).toBe(413);
    expect((await report(x, kidToken, 'r'.repeat(16_384))).status).toBe(200);
  });

  it('refuses control bytes and an empty report', async () => {
    const { x, kid } = setup();
    const kidToken = await x.tokenOf(kid.id);
    const before = x.written();
    expect((await json(await report(x, kidToken, 'a\u001b[31mb'))).error).toMatchObject({
      code: 'prompt_control_bytes',
    });
    expect((await json(await report(x, kidToken, '\ufeff'))).error).toMatchObject({
      code: 'invalid_request',
    });
    expect(x.written()).toEqual(before);
  });

  it('answers a repeated request id with the first report, and observes it', async () => {
    const { x, kid } = setup();
    const kidToken = await x.tokenOf(kid.id);
    const requestId = rid();
    const first = await json(await report(x, kidToken, 'Once.', requestId));
    const events = () =>
      (
        x.db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'peer_report'").get() as {
          n: number;
        }
      ).n;
    expect(await json(await report(x, kidToken, 'Once.', requestId))).toEqual(first);
    expect(events()).toBe(1);
    const conflict = await report(x, kidToken, 'Twice.', requestId);
    expect(conflict.status).toBe(409);
    expect((await json(conflict)).error).toMatchObject({ code: 'request_conflict' });
    expect(x.links.get(kid.id)?.report).toBe('Once.');
    expect(await json(await x.call('GET', `/requests/${requestId}`, kidToken))).toEqual({
      request_id: requestId,
      kind: 'report',
      report: first,
    });
    // The id space is shared with asks, sets and stops.
    const grandchild = x.child(kid.id);
    const asked = await x.call('POST', `/chats/${grandchild.id}/asks`, kidToken, {
      request_id: requestId,
      prompt: 'Go.',
    });
    expect((await json(asked)).error).toMatchObject({ code: 'request_conflict' });
    const set = await x.call('PUT', `/chats/${grandchild.id}/settings`, kidToken, {
      request_id: requestId,
      model: 'sonnet',
    });
    expect((await json(set)).error).toMatchObject({ code: 'request_conflict' });
    const askId = (
      await json(
        await x.call('POST', `/chats/${grandchild.id}/asks`, kidToken, {
          request_id: 'ask-1',
          prompt: 'Go.',
        }),
      )
    ).ask_id;
    expect(askId).toBeTypeOf('string');
    expect((await json(await report(x, kidToken, 'Again.', 'ask-1'))).error).toMatchObject({
      code: 'request_conflict',
    });
  });

  it('refuses while the owner has peers off', async () => {
    const { x, kid } = setup();
    const kidToken = await x.tokenOf(kid.id);
    const before = x.written();
    x.profiles.patchSettings(x.profile.id, { peerControl: false });
    const refused = await report(x, kidToken, 'Hello.');
    expect(refused.status).not.toBe(200);
    expect(x.links.get(kid.id)?.report).toBeNull();
    expect(x.written().links).toBe(before.links);
  });
});
