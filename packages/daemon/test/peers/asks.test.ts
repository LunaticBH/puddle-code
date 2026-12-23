/**
 * Exact peer asks (peer agents X13, roadmap 3.6, 3.11 and 3.12). An ask has
 * its own `peer_turns` row, its turn is reserved before the one send, a lost
 * send is never resent, and the reply waits in the bounded runtime results
 * until the caller reads and acknowledges it. Every clock, sleep and timer is
 * the test's own, so nothing here waits on the real clock.
 *
 * One case runs the real pinned helper (`windowsHide`) against the real
 * routes on a loopback server this test starts and closes.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { createAdaptorServer, type ServerType } from '@hono/node-server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CONCURRENT_TEMPLATE,
  PEER_ROUTE_ERRORS,
  peerAskRecordSchema,
  peerStartRequestSchema,
  puddlangStartSchema,
  type CreateSessionRequest,
} from '@puddle/shared';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { CLAUDE_TURN_ERRORS } from '../../src/agents/claude-code/turn-errors.js';
import { codex } from '../../src/agents/codex/index.js';
import { CODEX_TURN_ERRORS } from '../../src/agents/codex/turn-errors.js';
import { InteractiveControl } from '../../src/agents/interactive/control.js';
import { TURN_ERRORS } from '../../src/agents/turn-errors.js';
import { PEER_HELPER_ASSET, PEER_HELPER_TEXT } from '../../src/peers/helper/assets.js';
import { PeerStarts } from '../../src/peers/start.js';
import { ProgrammeTurnStore } from '../../src/puddlang/runtime-turn-store.js';
import { PuddlangStore } from '../../src/puddlang/store.js';
import { runtimeDirectory } from '../../src/runtime/ownership/storage.js';
import { RuntimeRequestRejected } from '../../src/runtime/transport/client.js';
import type { SessionCreationCaller } from '../../src/sessions/creation/caller.js';
import { peerAskWorld, type PeerAskWorld } from '../helpers/peer-ask-world.js';

const PORT = 40_531;
const HUMAN_INPUT = 'Human input interrupted the automated turn';
const NONCE = 'x35-signal-nonce-0001';
let world: PeerAskWorld | null = null;
let server: ServerType | null = null;
afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = null;
  await world?.close();
  world = null;
});

function setup(options: Parameters<typeof peerAskWorld>[1] = {}) {
  const x = peerAskWorld(PORT, options);
  world = x;
  const me = x.chat(x.root);
  const kid = x.child(me);
  return { x, me, kid };
}

async function json(response: Response) {
  return (await response.json()) as Record<string, unknown>;
}

function errorOf(body: Record<string, unknown>) {
  return (body.error as { code: string }).code;
}

function post(x: PeerAskWorld, token: string, chat: string, body: Record<string, unknown>) {
  return x.call('POST', `/chats/${chat}/asks`, token, {
    request_id: randomUUID().replace(/-/g, '').slice(0, 24),
    prompt: 'Review the plan.',
    ...body,
  });
}

const starts = (x: PeerAskWorld, chat: string) =>
  x.children.get(chat)!.requests.filter((request) => request.t === 'start-turn');

describe('sending an ask', () => {
  it('reserves the turn before the one send and returns the reply', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    let atSend: Record<string, unknown> | undefined;
    kid.onSend = () =>
      (atSend = x.db.prepare('SELECT * FROM peer_turns WHERE target_session_id = ?').get(kid.id) as
        Record<string, unknown> | undefined);
    const accepted = await post(x, token, kid.id, {});
    expect(accepted.status).toBe(202);
    const record = peerAskRecordSchema.parse(await accepted.json());
    const askId = record.ask_id;
    expect(record).toMatchObject({ chat_id: kid.id, status: 'awaiting_ready' });
    await x.settle();
    const [sent] = starts(x, kid.id);
    expect(sent).toBeDefined();
    // The row named this runtime and turn before the owner saw the prompt.
    expect(atSend).toMatchObject({ runtime_id: kid.runtimeId, turn: sent!.turn });
    expect(x.row(askId)).toMatchObject({ status: 'running' });

    kid.result(sent!.turn!, { status: 'completed', reply: 'Looks right.' });
    await x.settle();
    const read = await json(await x.call('GET', `/asks/${askId}`, token));
    expect(read).toMatchObject({ status: 'completed', reply: 'Looks right.', reply_bytes: 12 });
    // No prompt or reply is stored on the ask row or in its event.
    expect(JSON.stringify(x.row(askId))).not.toContain('Review the plan.');
    expect(JSON.stringify(x.row(askId))).not.toContain('Looks right.');
    const events = x.db
      .prepare("SELECT payload FROM events WHERE type = 'peer_ask_settled'")
      .all() as Array<{ payload: string }>;
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).not.toContain('Looks right.');
  });

  it('never resends a send whose reply was lost', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    kid.loseNextSend = true;
    const record = await json(await post(x, token, kid.id, {}));
    await x.settle();
    expect(starts(x, kid.id)).toHaveLength(1);
    await x.drive(() => false, 50);
    expect(starts(x, kid.id)).toHaveLength(1);
    // The owner had accepted it: its result still arrives, once.
    kid.result(starts(x, kid.id)[0]!.turn!, { status: 'completed', reply: 'Late.' });
    await x.settle();
    expect(x.row(record.ask_id as string)).toMatchObject({ status: 'completed' });
    expect(starts(x, kid.id)).toHaveLength(1);
  });

  it('keeps an ask open when a failed send may have been admitted, and shows its reply', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    // A generic failure can follow accepted work: the owner committed the turn.
    kid.failNextSend = {
      error: new RuntimeRequestRejected('failed', 'synthetic failure', 'start-turn'),
      admitted: true,
    };
    const record = await json(await post(x, token, kid.id, {}));
    const askId = record.ask_id as string;
    await x.settle();
    expect(starts(x, kid.id)).toHaveLength(1);
    // Not a not-sent claim: the prompt may have reached the child.
    expect(x.row(askId)).toMatchObject({ status: 'running', error_code: null });
    kid.result(starts(x, kid.id)[0]!.turn!, { status: 'completed', reply: 'Done after all.' });
    await x.settle();
    expect(await json(await x.call('GET', `/asks/${askId}`, token))).toMatchObject({
      status: 'completed',
      reply: 'Done after all.',
    });
    expect(starts(x, kid.id)).toHaveLength(1);
    expect(kid.writes).toEqual([]);
  });

  it('ends an ask whose failed send may have been admitted at its deadline with one cancel', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    kid.failNextSend = {
      error: new RuntimeRequestRejected('duplicate_request', 'synthetic duplicate', 'start-turn'),
      admitted: true,
    };
    const record = await json(await post(x, token, kid.id, { deadline_seconds: 60 }));
    await x.settle();
    await x.advance(60_000);
    const cancels = kid.requests.filter((request) => request.t === 'cancel-turn');
    expect(cancels).toHaveLength(1);
    expect(x.row(record.ask_id as string)).toMatchObject({
      status: 'deadline',
      cancellation_attempted: 1,
    });
    expect(starts(x, kid.id)).toHaveLength(1);
  });

  it('settles not_sent only when the owner refused the send before admitting it', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    kid.failNextSend = {
      error: new RuntimeRequestRejected('busy', 'synthetic busy', 'start-turn'),
      admitted: false,
    };
    const record = await json(await post(x, token, kid.id, {}));
    await x.settle();
    expect(x.row(record.ask_id as string)).toMatchObject({
      status: 'not_sent',
      error_code: 'not_sent',
    });
    expect(starts(x, kid.id)).toHaveLength(1);
    expect(x.openSleeps()).toEqual([]);
  });

  it('settles unknown when a failed send leaves no result within the discovery window', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    kid.failNextSend = { error: new Error('synthetic transport failure'), admitted: false };
    const record = await json(await post(x, token, kid.id, {}));
    const askId = record.ask_id as string;
    await x.settle();
    expect(x.row(askId)).toMatchObject({ status: 'running' });
    await x.drive(() => x.row(askId)!.status !== 'running');
    expect(x.row(askId)).toMatchObject({
      status: 'unknown',
      error_code: 'runtime_outcome_unknown',
    });
    expect(starts(x, kid.id)).toHaveLength(1);
    expect(x.openSleeps()).toEqual([]);
  });

  it('returns the first ask for a repeated request id and refuses another body', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const body = { request_id: 'same-id', prompt: 'One.' };
    const first = await json(await post(x, token, kid.id, body));
    await x.settle();
    const again = await post(x, token, kid.id, body);
    expect(again.status).toBe(202);
    expect((await json(again)).ask_id).toBe(first.ask_id);
    const other = await post(x, token, kid.id, { ...body, prompt: 'Two.' });
    expect(other.status).toBe(409);
    expect(errorOf(await json(other))).toBe('request_conflict');
    expect(x.written().asks).toBe(1);
    expect(starts(x, kid.id)).toHaveLength(1);
  });

  it('holds an ask to a child that is not ready and sends it once ready', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    kid.ready = false;
    kid.connected = false;
    const record = await json(await post(x, token, kid.id, {}));
    await x.drive(() => x.sleeps.length >= 5);
    expect(x.row(record.ask_id as string)).toMatchObject({
      status: 'awaiting_ready',
      runtime_id: null,
    });
    kid.connected = true;
    await x.drive(() => x.sleeps.length >= 8);
    expect(starts(x, kid.id)).toHaveLength(0);
    kid.ready = true;
    await x.drive(() => starts(x, kid.id).length > 0);
    expect(starts(x, kid.id)).toHaveLength(1);
    expect(x.row(record.ask_id as string)).toMatchObject({ status: 'running' });
    // Every readiness step was at most 100 ms.
    expect(Math.max(...x.sleeps.map((sleep) => sleep.ms))).toBeLessThanOrEqual(100);
  });

  it('settles child_not_ready after 3 minutes with nothing sent', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    kid.ready = false;
    const startedAt = x.now();
    const record = await json(await post(x, token, kid.id, {}));
    await x.drive(() => x.row(record.ask_id as string)!.status !== 'awaiting_ready');
    expect(x.row(record.ask_id as string)).toMatchObject({
      status: 'child_not_ready',
      runtime_id: null,
      turn: null,
    });
    expect(x.now() - startedAt).toBeGreaterThanOrEqual(180_000);
    expect(x.now() - startedAt).toBeLessThan(181_000);
    expect(starts(x, kid.id)).toHaveLength(0);
    expect(x.openSleeps()).toEqual([]);
  });

  it('turns a CRLF and BOM prompt into LF text and refuses other control bytes', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    await post(x, token, kid.id, { prompt: '\ufeffFirst\r\nSecond\rThird\twith a tab' });
    await x.settle();
    // The child's first ask carries the child header, then the task as LF text.
    expect(
      starts(x, kid.id)[0]!.prompt!.endsWith('\n\nTask:\nFirst\nSecond\nThird\twith a tab'),
    ).toBe(true);

    const other = x.child(me);
    const before = x.written();
    for (const prompt of ['bell\u0007', 'esc\u001b[31m', 'c1\u0085', 'nul\u0000', 'del\u007f']) {
      const refused = await post(x, token, other.id, { prompt });
      expect(refused.status, JSON.stringify(prompt)).toBe(400);
      expect(await json(refused)).toEqual({
        error: {
          code: 'prompt_control_bytes',
          message: PEER_ROUTE_ERRORS.prompt_control_bytes.message,
        },
      });
    }
    const large = await post(x, token, other.id, { prompt: 'x'.repeat(61_441) });
    expect(large.status).toBe(413);
    expect(errorOf(await json(large))).toBe('prompt_too_large');
    expect(x.written()).toEqual(before);
  });

  it('delivers a UTF-16 prompt file sent by the real helper as LF text', async () => {
    // The server comes first: the grants and the guard take its port.
    let app: { fetch(request: Request): Response | Promise<Response> } | null = null;
    server = createAdaptorServer({ fetch: (request: Request) => app!.fetch(request) });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const x = peerAskWorld(port);
    world = x;
    app = x.app;
    const me = x.chat(x.root);
    const kid = x.child(me);
    const runtimeId = x.launch(me);
    expect(await x.attach(runtimeId)).not.toBeNull();
    const helpers = join(runtimeDirectory(x.home, runtimeId), 'helpers');
    mkdirSync(helpers, { recursive: true, mode: 0o700 });
    const script = join(helpers, PEER_HELPER_ASSET);
    writeFileSync(script, PEER_HELPER_TEXT);
    const file = join(x.home, 'prompt.txt');
    writeFileSync(
      file,
      Buffer.concat([
        Buffer.from([0xff, 0xfe]),
        Buffer.from('Caf\u00e9 plan\r\nTwo\r\n', 'utf16le'),
      ]),
    );
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env))
      if (value !== undefined && !/^(CLAUDE|ANTHROPIC|PUDDLE_)/i.test(key)) env[key] = value;
    const code = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [script, 'ask', kid.id, '--prompt-file', file, '--no-wait'],
        { cwd: x.home, env, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] },
      );
      child.on('error', reject);
      child.on('close', resolve);
    });
    expect(code).toBe(0);
    await x.settle();
    const sent = starts(x, kid.id).map((request) => request.prompt!);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.endsWith('\n\nTask:\nCaf\u00e9 plan\nTwo\n')).toBe(true);
  });

  it("sends the child header with a started child's first ask only", async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    await post(x, token, kid.id, { prompt: 'Read the plan.' });
    await x.settle();
    const [first] = starts(x, kid.id);
    expect(first!.prompt!.startsWith('[Puddle peer chat]\n')).toBe(true);
    expect(first!.prompt).toContain(`chat ${me}.`);
    expect(first!.prompt).toContain('Access requested: You may change files in this folder.');
    expect(first!.prompt!.endsWith('\n\nTask:\nRead the plan.')).toBe(true);
    kid.result(first!.turn!, { status: 'completed', reply: 'Read.' });
    await x.settle();
    await post(x, token, kid.id, { prompt: 'Now the tests.' });
    await x.settle();
    expect(starts(x, kid.id)[1]!.prompt).toBe('Now the tests.');
  });

  it("makes a started child's first native turn the header with the folder note, then the task (X37)", async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    // A started child gets no launch prompt (launch-note.test.ts), so the
    // first turn it is sent is this ask: nothing went before it.
    expect(starts(x, kid.id)).toEqual([]);
    await post(x, token, kid.id, { prompt: 'Read the plan.' });
    await x.settle();
    const sent = starts(x, kid.id);
    expect(sent).toHaveLength(1);
    const lines = sent[0]!.prompt!.split('\n');
    expect(lines[0]).toBe('[Puddle peer chat]');
    const folder = lines.findIndex((line) => line.startsWith('Folder: '));
    expect(lines[folder + 1]).toBe(DEFAULT_CONCURRENT_TEMPLATE);
    expect(lines[folder + 2]).toMatch(/^Your reply: /);
    expect(sent[0]!.prompt!.endsWith('\n\nTask:\nRead the plan.')).toBe(true);

    // The owner's own note goes in its place, and an empty one adds no line.
    x.profiles.patchSettings(x.profile.id, { concurrentTemplate: 'Ask before you commit.' });
    const custom = x.child(me);
    await post(x, token, custom.id, { prompt: 'Go.' });
    await x.settle();
    const customLines = starts(x, custom.id)[0]!.prompt!.split('\n');
    const at = customLines.findIndex((line) => line.startsWith('Folder: '));
    expect(customLines[at + 1]).toBe('Ask before you commit.');
    x.profiles.patchSettings(x.profile.id, { concurrentTemplate: '' });
    const bare = x.child(me);
    await post(x, token, bare.id, { prompt: 'Go.' });
    await x.settle();
    const bareLines = starts(x, bare.id)[0]!.prompt!.split('\n');
    const bareAt = bareLines.findIndex((line) => line.startsWith('Folder: '));
    expect(bareLines[bareAt + 1]).toMatch(/^Your reply: /);
  });

  it('leaves the folder note out of a child in a chat project, which never gets it (X37 review)', async () => {
    const { x, me, kid } = setup();
    // A chat project's chats get neither the preamble nor the concurrency
    // note (SPEC §4 item 2), so a peer child there gets none in its header.
    x.db
      .prepare(
        "UPDATE projects SET kind = 'chat' WHERE id = (SELECT project_id FROM sessions WHERE id = ?)",
      )
      .run(kid.id);
    const token = await x.tokenOf(me);
    await post(x, token, kid.id, { prompt: 'Read the plan.' });
    await x.settle();
    const lines = starts(x, kid.id)[0]!.prompt!.split('\n');
    expect(lines[0]).toBe('[Puddle peer chat]');
    expect(lines).not.toContain(DEFAULT_CONCURRENT_TEMPLATE);
    const folder = lines.findIndex((line) => line.startsWith('Folder: '));
    expect(lines[folder + 1]).toMatch(/^Your reply: /);
  });

  it('puts the folder note in a relay sent as the first message (X37)', async () => {
    const { x, me, kid } = setup();
    const target = x.child(me);
    const token = await x.tokenOf(me);
    await post(x, token, kid.id, { prompt: 'Review the plan.' });
    await x.settle();
    kid.result(starts(x, kid.id)[0]!.turn!, { status: 'completed', reply: 'Use a mutex.' });
    await x.settle();
    const row = x.db
      .prepare('SELECT ask_id FROM peer_turns WHERE target_session_id = ?')
      .get(kid.id) as { ask_id: string };
    const relayed = await x.call('POST', '/relays', token, {
      request_id: randomUUID().replace(/-/g, '').slice(0, 24),
      ask_id: row.ask_id,
      chat_id: target.id,
      instruction: 'Check it.',
    });
    expect(relayed.status).toBe(202);
    await x.settle();
    const lines = starts(x, target.id)[0]!.prompt!.split('\n');
    const folder = lines.findIndex((line) => line.startsWith('Folder: '));
    expect(lines[folder + 1]).toBe(DEFAULT_CONCURRENT_TEMPLATE);
  });

  it('settles owner_took_over when free human input ends the turn', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const record = await json(await post(x, token, kid.id, {}));
    await x.settle();
    kid.result(starts(x, kid.id)[0]!.turn!, { status: 'interrupted', error: HUMAN_INPUT });
    await x.settle();
    expect(x.row(record.ask_id as string)).toMatchObject({ status: 'owner_took_over' });
    expect(kid.writes).toEqual([]);
  });

  it('never gives a turn number that a puddlang or huddle turn holds', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const binding = kid.binding();
    const placement = {
      session_id: binding.active_session_id,
      segment_id: binding.active_segment_id!,
    };
    // A huddle ask holds turn 1 on the child's runtime.
    x.db
      .prepare(
        `INSERT INTO huddle_runtime_turns (owner_runtime_id, operation_id, execution_id,
        invocation_id, intent, runtime_id, turn, session_id, segment_id, expected_ref)
        VALUES (?, 'op', 'exec', 'inv', 'ask', ?, 1, ?, ?, NULL)`,
      )
      .run(kid.runtimeId, kid.runtimeId, kid.id, placement.segment_id);
    // A puddlang programme reserves on the same runtime after the ask's
    // reservation and before its send, while no result row exists yet.
    const run = new PuddlangStore(x.db).create(
      x.profile.id,
      puddlangStartSchema.parse({ id: randomUUID(), source: 'export default null;' }),
    ).run;
    let programme = 0;
    kid.onSend = () => {
      programme = new ProgrammeTurnStore(x.db).reserve(
        { runId: run.id, operationId: 1, profileId: x.profile.id },
        kid.runtimeId,
        placement,
        null,
        0,
      );
    };
    await post(x, token, kid.id, {});
    await x.settle();
    const first = starts(x, kid.id)[0]!.turn!;
    expect(first).toBe(2);
    expect(programme).toBe(3);
    kid.onSend = undefined;
    kid.result(first, { status: 'completed', reply: 'one' });
    await x.settle();
    await post(x, token, kid.id, {});
    await x.settle();
    expect(starts(x, kid.id)[1]!.turn).toBe(4);
  });
});

describe('a reason with every failed ask (X38)', () => {
  const settledEvents = (x: PeerAskWorld) =>
    (
      x.db
        .prepare("SELECT payload FROM events WHERE type = 'peer_ask_settled' ORDER BY rowid")
        .all() as Array<{ payload: string }>
    ).map((row) => JSON.parse(row.payload) as Record<string, unknown>);

  /** Sends one ask and ends its turn with `result`, as the owner retains it. */
  async function ended(
    x: PeerAskWorld,
    token: string,
    kid: ReturnType<PeerAskWorld['child']>,
    result: { status: string; error?: string },
  ) {
    const askId = (await json(await post(x, token, kid.id, {}))).ask_id as string;
    await x.settle();
    kid.result(starts(x, kid.id).at(-1)!.turn!, result);
    await x.settle();
    return askId;
  }

  it('settles a replaced prompt failed, turn_failed, with reason prompt_replaced and the code only', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const askId = await ended(x, token, kid, {
      status: 'failed',
      error: TURN_ERRORS.promptReplaced,
    });
    const read = peerAskRecordSchema.parse(
      await json(await x.call('GET', `/asks/${askId}`, token)),
    );
    expect(read).toMatchObject({
      status: 'failed',
      error: 'turn_failed',
      reason: 'prompt_replaced',
    });
    expect(x.row(askId)).toMatchObject({ reason: 'prompt_replaced' });
    const [event] = settledEvents(x);
    expect(event).toEqual({
      ask_id: askId,
      chat_id: kid.id,
      status: 'failed',
      reason: 'prompt_replaced',
    });
    // Neither the row nor the event carries the text itself.
    expect(JSON.stringify(x.row(askId))).not.toContain(TURN_ERRORS.promptReplaced);
    expect(JSON.stringify(event)).not.toContain('replaced the');
  });

  it("reads real run 1's Codex text as input_interrupted, and never as a takeover", async () => {
    const { x, me, kid } = setup({ turnFailureReasons: codex.turnFailureReasons });
    const token = await x.tokenOf(me);
    const askId = await ended(x, token, kid, {
      status: 'failed',
      error: CODEX_TURN_ERRORS.inputInterrupted,
    });
    expect(x.row(askId)).toMatchObject({
      status: 'failed',
      error_code: 'turn_failed',
      reason: 'input_interrupted',
    });
    expect(settledEvents(x)[0]).toMatchObject({ status: 'failed', reason: 'input_interrupted' });
  });

  it('settles a headless Claude permission refusal failed with reason permission_needed (X47)', async () => {
    const { x, me, kid } = setup({ turnFailureReasons: claudeCode.turnFailureReasons });
    const token = await x.tokenOf(me);
    const askId = await ended(x, token, kid, {
      status: 'failed',
      error: CLAUDE_TURN_ERRORS.permissionNeeded,
    });
    const read = peerAskRecordSchema.parse(
      await json(await x.call('GET', `/asks/${askId}`, token)),
    );
    expect(read).toMatchObject({
      status: 'failed',
      error: 'turn_failed',
      reason: 'permission_needed',
    });
    expect(x.row(askId)).toMatchObject({ reason: 'permission_needed' });
    const [event] = settledEvents(x);
    expect(event).toEqual({
      ask_id: askId,
      chat_id: kid.id,
      status: 'failed',
      reason: 'permission_needed',
    });
    // The code only: neither the row nor the event carries Claude's text.
    expect(JSON.stringify(x.row(askId))).not.toContain('tool permission');
    expect(JSON.stringify(event)).not.toContain('tool permission');
  });

  it("settles Codex's recorded level and model refusals with their own codes (X4)", async () => {
    const { x, me, kid } = setup({
      turnFailureReasons: codex.turnFailureReasons,
      launchRefusal: codex.launchRefusal,
    });
    const token = await x.tokenOf(me);
    // As the bridged control ends a failed turn (codex/control.ts), 0.177.4 texts.
    const level = await ended(x, token, kid, {
      status: 'failed',
      error:
        "Agent turn failed: This reasoning level isn't available for the selected model in your workspace.",
    });
    const model = await ended(x, token, kid, {
      status: 'failed',
      error:
        "Agent turn failed: The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account.",
    });
    // The code says what to do, so neither carries a reason (X4 review): the
    // helper prints no agent_failed line that would advise trying again.
    expect(x.row(level)).toMatchObject({
      status: 'failed',
      error_code: 'effort_unsupported',
      reason: null,
    });
    expect(x.row(model)).toMatchObject({
      status: 'failed',
      error_code: 'model_refused',
      reason: null,
    });
    const read = peerAskRecordSchema.parse(
      await json(await x.call('GET', `/asks/${model}`, token)),
    );
    expect(read).toMatchObject({ status: 'failed', error: 'model_refused' });
    expect(read).not.toHaveProperty('reason');
    expect(settledEvents(x)).toEqual([
      { ask_id: level, chat_id: kid.id, status: 'failed' },
      { ask_id: model, chat_id: kid.id, status: 'failed' },
    ]);
    // The code only: no provider text reaches the record or the event.
    expect(JSON.stringify(read)).not.toContain('ChatGPT');
    expect(JSON.stringify(settledEvents(x))).not.toContain('reasoning level');
    // Any other failure keeps turn_failed and its reason.
    const other = await ended(x, token, kid, { status: 'failed', error: 'Agent turn failed: x' });
    expect(x.row(other)).toMatchObject({ error_code: 'turn_failed', reason: 'agent_failed' });
  });

  it('settles a refusal the app-server sent as a turn/start error the same way (X4 review)', async () => {
    const { x, me, kid } = setup({
      turnFailureReasons: codex.turnFailureReasons,
      launchRefusal: codex.launchRefusal,
    });
    const token = await x.tokenOf(me);
    // codex/control.ts finishes a rejected turn/start with the provider's own
    // message, with no `Agent turn ` head, so the X38 reason alone reads other.
    const level = await ended(x, token, kid, {
      status: 'failed',
      error: "This reasoning level isn't available for the selected model in your workspace.",
    });
    const model = await ended(x, token, kid, {
      status: 'failed',
      error: "The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account.",
    });
    expect(x.row(level)).toMatchObject({ error_code: 'effort_unsupported', reason: null });
    expect(x.row(model)).toMatchObject({ error_code: 'model_refused', reason: null });
    expect(JSON.stringify(settledEvents(x))).not.toContain('reason');
  });

  it('reads a Codex text as other for a child whose adapter does not declare it', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const askId = await ended(x, token, kid, {
      status: 'failed',
      error: CODEX_TURN_ERRORS.inputInterrupted,
    });
    expect(x.row(askId)).toMatchObject({ status: 'failed', reason: 'other' });
  });

  it('settles a changed conversation interrupted with reason conversation_changed', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const askId = await ended(x, token, kid, {
      status: 'interrupted',
      error: TURN_ERRORS.conversationChanged,
    });
    const read = peerAskRecordSchema.parse(
      await json(await x.call('GET', `/asks/${askId}`, token)),
    );
    expect(read).toMatchObject({
      status: 'interrupted',
      error: 'interrupted',
      reason: 'conversation_changed',
    });
    expect(settledEvents(x)[0]).toMatchObject({
      status: 'interrupted',
      reason: 'conversation_changed',
    });
  });

  it('gives provider text other and every status but failed and interrupted no reason', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const provider = await ended(x, token, kid, {
      status: 'failed',
      error: 'Provider says: quota for gpt-x reached at 10:00',
    });
    expect(x.row(provider)).toMatchObject({ status: 'failed', reason: 'other' });
    expect(JSON.stringify(settledEvents(x).at(-1))).not.toContain('quota');
    const human = await ended(x, token, kid, {
      status: 'interrupted',
      error: TURN_ERRORS.humanInput,
    });
    expect(x.row(human)).toMatchObject({ status: 'owner_took_over', reason: null });
    const done = await ended(x, token, kid, { status: 'completed', reply: 'Fine.' } as never);
    const cancelled = await ended(x, token, kid, {
      status: 'cancelled',
      error: TURN_ERRORS.cancelled,
    });
    // A record with no reason leaves the key out, as the event does, so an
    // older helper that prints every key adds no `reason: none` line to it.
    for (const id of [human, done, cancelled]) {
      expect(x.row(id)).toMatchObject({ reason: null });
      const body = await json(await x.call('GET', `/asks/${id}`, token));
      expect(body).not.toHaveProperty('reason');
      expect(peerAskRecordSchema.parse(body).reason).toBeUndefined();
    }
    const failed = await json(await x.call('GET', `/asks/${provider}`, token));
    expect(failed).toMatchObject({ reason: 'other' });
    for (const event of settledEvents(x).slice(1)) expect(event).not.toHaveProperty('reason');
  });

  it('keeps the reason after the runtime result is reclaimed', async () => {
    const limits = { runtime: { turns: 1, bytes: 1 << 30 }, host: { turns: 8192, bytes: 1 << 30 } };
    const { x, me, kid } = setup({ limits });
    const token = await x.tokenOf(me);
    const first = await ended(x, token, kid, {
      status: 'failed',
      error: TURN_ERRORS.promptReplaced,
    });
    const turn = starts(x, kid.id)[0]!.turn!;
    expect((await x.call('POST', `/asks/${first}/ack`, token, {})).status).toBe(200);
    // The next ask's reservation reclaims the consumed result of the first.
    await ended(x, token, kid, { status: 'completed', reply: 'Next.' } as never);
    expect(
      x.db
        .prepare('SELECT COUNT(*) AS n FROM runtime_turns WHERE runtime_id = ? AND turn = ?')
        .get(kid.runtimeId, turn),
    ).toEqual({ n: 0 });
    const read = peerAskRecordSchema.parse(
      await json(await x.call('GET', `/asks/${first}`, token)),
    );
    expect(read).toMatchObject({
      status: 'failed',
      error: 'turn_failed',
      reason: 'prompt_replaced',
    });
  });
});

describe('asks only to a child with exact control (X35)', () => {
  /** One native turn of a hook-based control, from its start to its end. */
  const nativeTurn = (control: InteractiveControl, ref: string, turnId: string) => ({
    start: () =>
      control.signal({
        nonce: NONCE,
        event: 'turn_start',
        agent_session_ref: ref,
        turn_id: turnId,
      }),
    end: () =>
      control.signal({
        nonce: NONCE,
        event: 'turn_complete',
        agent_session_ref: ref,
        turn_id: turnId,
        reply: 'Done.',
      }),
  });

  it('refuses a child whose runtime reads fallback after launch, writing nothing', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    kid.nativeSync = 'fallback';
    kid.status = 'running';
    const before = x.written();
    const refused = await post(x, token, kid.id, {});
    expect(refused.status).toBe(409);
    expect(await json(refused)).toEqual({
      error: {
        code: 'peer_not_askable',
        message: PEER_ROUTE_ERRORS.peer_not_askable.message,
      },
    });
    await x.settle();
    // No ask row, no event, no turn reservation, and nothing reached the child.
    expect(x.written()).toEqual(before);
    expect(kid.requests).toEqual([]);
    expect(x.openTimers()).toEqual([]);
    expect(x.openSleeps()).toEqual([]);
  });

  it('settles an admitted ask not_sent at once when the child turns fallback', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const askFor = vi.spyOn(x.turns, 'askFor');
    kid.ready = false;
    const record = await json(await post(x, token, kid.id, {}));
    const askId = record.ask_id as string;
    await x.drive(() => x.sleeps.length >= 3);
    expect(x.row(askId)).toMatchObject({ status: 'awaiting_ready' });
    // The lifecycle bridge reports itself unavailable: fallback is latched.
    kid.nativeSync = 'fallback';
    const at = x.now();
    await x.drive(() => x.row(askId)!.status !== 'awaiting_ready');
    expect(x.row(askId)).toMatchObject({
      status: 'not_sent',
      error_code: 'peer_not_askable',
      runtime_id: null,
      turn: null,
    });
    // Within the readiness step that was already running, not after 3 minutes.
    expect(x.now() - at).toBeLessThanOrEqual(100);
    expect(askFor).not.toHaveBeenCalled();
    expect(kid.requests).toEqual([]);
    expect(x.openSleeps()).toEqual([]);
    expect(x.openTimers()).toEqual([]);
    const read = await json(await x.call('GET', `/asks/${askId}`, token));
    expect(read).toMatchObject({ status: 'not_sent', error: 'peer_not_askable' });
  });

  it('settles not_sent when the send meets fallback before anything is reserved', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    // Fallback is published while askFor awaits its own inspection.
    kid.onInspect = () => {
      kid.nativeSync = 'fallback';
    };
    const at = x.now();
    const record = await json(await post(x, token, kid.id, {}));
    await x.drive(() => x.row(record.ask_id as string)!.status !== 'awaiting_ready');
    expect(x.row(record.ask_id as string)).toMatchObject({
      status: 'not_sent',
      error_code: 'peer_not_askable',
      turn: null,
    });
    expect(x.now() - at).toBe(0);
    expect(kid.requests.map((request) => request.t)).toEqual(['inspect']);
    expect(x.written().turns).toBe(0);
    expect(x.openSleeps()).toEqual([]);
  });

  it('waits for a child whose fallback was read before launch preparation ended', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    // The value a runtime starts with, before prepare publishes its reading.
    kid.nativeSync = 'fallback';
    kid.status = 'starting';
    const accepted = await post(x, token, kid.id, {});
    expect(accepted.status).toBe(202);
    const askId = (await json(accepted)).ask_id as string;
    await x.drive(() => x.sleeps.length >= 5);
    expect(x.row(askId)).toMatchObject({ status: 'awaiting_ready' });
    expect(starts(x, kid.id)).toHaveLength(0);
    // Prepare resolves: full, while the status is still starting.
    kid.nativeSync = 'full';
    await x.drive(() => starts(x, kid.id).length > 0);
    expect(starts(x, kid.id)).toHaveLength(1);
    expect(x.row(askId)).toMatchObject({ status: 'running' });
    await x.drive(() => false, 20);
    expect(starts(x, kid.id)).toHaveLength(1);
  });

  it('still waits on agent_not_live and runtime_busy, then sends once', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    // Not live: the daemon holds no connection to the child yet.
    kid.connected = false;
    const first = await json(await post(x, token, kid.id, {}));
    await x.drive(() => x.sleeps.length >= 4);
    expect(x.row(first.ask_id as string)).toMatchObject({ status: 'awaiting_ready' });
    kid.connected = true;
    await x.drive(() => starts(x, kid.id).length > 0);
    expect(starts(x, kid.id)).toHaveLength(1);
    kid.result(starts(x, kid.id)[0]!.turn!, { status: 'completed', reply: 'One.' });
    await x.settle();

    // Busy: the control stops being ready while askFor inspects the owner.
    kid.onInspect = () => {
      kid.onInspect = undefined;
      kid.ready = false;
    };
    const second = await json(await post(x, token, kid.id, {}));
    const askId = second.ask_id as string;
    await x.drive(() => x.sleeps.length >= 8);
    expect(x.row(askId)).toMatchObject({ status: 'awaiting_ready', turn: null });
    expect(starts(x, kid.id)).toHaveLength(1);
    kid.ready = true;
    await x.drive(() => starts(x, kid.id).length > 1);
    expect(starts(x, kid.id)).toHaveLength(2);
    expect(x.row(askId)).toMatchObject({ status: 'running' });
  });

  it('sends to a hook-based child only after its launch turn completes', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    // A launch with a prompt: the control waits for that first native turn.
    const control = new InteractiveControl(() => {}, '\u001b', true);
    control.lifecycle('native-ref', false);
    kid.control = control;
    const askId = (await json(await post(x, token, kid.id, {}))).ask_id as string;
    await x.drive(() => x.sleeps.length >= 4);
    expect(x.row(askId)).toMatchObject({ status: 'awaiting_ready' });
    const launch = nativeTurn(control, 'native-ref', 'launch-turn');
    launch.start();
    await x.drive(() => x.sleeps.length >= 8);
    expect(starts(x, kid.id)).toHaveLength(0);
    launch.end();
    await x.drive(() => starts(x, kid.id).length > 0);
    expect(starts(x, kid.id)).toHaveLength(1);
    expect(x.row(askId)).toMatchObject({ status: 'running' });
  });

  it('sends the first ask to an interactive Claude child only after its join note turn (X40)', async () => {
    const { x, me } = setup();
    const token = await x.tokenOf(me);
    // The start service decides the launch note. The created chat's control is
    // built from the prompt that note gives, as `interactiveResource` builds it
    // (launch-note.test.ts pins the real creation).
    const claude = {
      id: 'claude-code',
      displayName: 'Claude Code',
      capabilities: { skipPermissions: false },
      scriptedTurns: true,
      prepareLifecycleLaunch: () => Promise.reject(new Error('Not launched in this test')),
    } as unknown as AgentAdapter;
    let launchPrompt: string | undefined;
    const create = vi.fn(
      async (
        input: CreateSessionRequest,
        mode: 'interactive' | 'headless',
        _programme: unknown,
        creation: SessionCreationCaller | undefined,
        options?: { launchNote?: 'omit' },
      ) => {
        launchPrompt = options?.launchNote === 'omit' ? undefined : DEFAULT_CONCURRENT_TEMPLATE;
        x.sessions.create(
          {
            id: randomUUID(),
            project_id: input.project_id,
            account_id: input.account_id!,
            worktree_path: input.join_worktree!,
            base_branch: 'main',
            branch: 'main',
            separate_branch: false,
            kind: 'agent',
            agent_type: 'runtime-test',
            agent_mode: mode,
            title: input.title ?? null,
            skip_permissions: false,
          },
          undefined,
          creation,
        );
      },
    );
    const peerStarts = new PeerStarts({
      sessions: x.sessions,
      accounts: x.accounts,
      profiles: x.profiles,
      links: x.links,
      events: x.events,
      adapters: { has: () => true, get: () => claude },
      paths: { profilesDir: join(x.home, 'profiles') },
      service: { create } as never,
      asks: x.asks,
    });
    const started = await peerStarts.start(
      { profileId: x.profile.id, sessionId: me },
      peerStartRequestSchema.parse({ request_id: randomUUID(), account: 'fixture' }),
    );
    expect(create.mock.calls[0]![4]).toEqual({ unattended: true });
    expect(launchPrompt).toBe(DEFAULT_CONCURRENT_TEMPLATE);
    // The default title is unchanged.
    expect(started.title).toMatch(/^Peer of ".+" on fixture$/);
    expect(x.sessions.get(started.chat_id).title).toBe(started.title);

    const kid = x.connect(started.chat_id);
    const control = new InteractiveControl(() => {}, '\u001b', launchPrompt !== undefined);
    control.lifecycle('native-ref', false);
    kid.control = control;
    const askId = (await json(await post(x, token, kid.id, {}))).ask_id as string;
    await x.drive(() => x.sleeps.length >= 4);
    expect(x.row(askId)).toMatchObject({ status: 'awaiting_ready' });
    expect(starts(x, kid.id)).toHaveLength(0);
    // The join note's turn starts, and the ask still waits while it runs.
    const note = nativeTurn(control, 'native-ref', 'join-note-turn');
    note.start();
    await x.drive(() => x.sleeps.length >= 8);
    expect(starts(x, kid.id)).toHaveLength(0);
    expect(x.row(askId)).toMatchObject({ status: 'awaiting_ready' });
    note.end();
    await x.drive(() => starts(x, kid.id).length > 0);
    expect(starts(x, kid.id)).toHaveLength(1);
    expect(starts(x, kid.id)[0]!.prompt!.startsWith('[Puddle peer chat]\n')).toBe(true);
    expect(x.row(askId)).toMatchObject({ status: 'running' });
  });

  it('sends to a hook-based child only after a turn it is running completes', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const control = new InteractiveControl(() => {}, '\u001b', false);
    control.lifecycle('native-ref', false);
    kid.control = control;
    const own = nativeTurn(control, 'native-ref', 'own-turn');
    own.start();
    const askId = (await json(await post(x, token, kid.id, {}))).ask_id as string;
    await x.drive(() => x.sleeps.length >= 6);
    expect(x.row(askId)).toMatchObject({ status: 'awaiting_ready' });
    expect(starts(x, kid.id)).toHaveLength(0);
    own.end();
    await x.drive(() => starts(x, kid.id).length > 0);
    expect(starts(x, kid.id)).toHaveLength(1);
  });
});

describe('waiting and ending', () => {
  it('waits 45 s by default and refuses a wait over the cap with no timer left', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const record = await json(await post(x, token, kid.id, {}));
    await x.settle();
    const startedAt = x.now();
    let done: Record<string, unknown> | undefined;
    void x.asks
      .wait(
        { profileId: x.profile.id, sessionId: me },
        record.ask_id as string,
        undefined,
        new AbortController().signal,
      )
      .then((view) => (done = view));
    await x.drive(() => done !== undefined);
    expect(done).toMatchObject({ status: 'running' });
    expect(x.now() - startedAt).toBe(45_000);
    expect(x.openSleeps()).toEqual([]);

    const sleeps = x.sleeps.length;
    const timers = x.openTimers().length;
    const over = await x.call('GET', `/asks/${record.ask_id as string}?wait=51`, token);
    expect(over.status).toBe(400);
    expect(errorOf(await json(over))).toBe('invalid_request');
    expect(x.sleeps.length).toBe(sleeps);
    expect(x.openTimers().length).toBe(timers);
    expect(x.openSleeps()).toEqual([]);
  });

  it('sends one cancel at the deadline', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const record = await json(await post(x, token, kid.id, { deadline_seconds: 60 }));
    await x.settle();
    await x.advance(60_000);
    const cancels = () => kid.requests.filter((request) => request.t === 'cancel-turn');
    expect(cancels()).toHaveLength(1);
    expect(kid.writes).toHaveLength(1);
    expect(x.row(record.ask_id as string)).toMatchObject({
      status: 'deadline',
      cancellation_attempted: 1,
    });
    await x.advance(3_600_000);
    expect(cancels()).toHaveLength(1);
    // A later cancel by the caller sends nothing more.
    const again = await x.call('POST', `/asks/${record.ask_id as string}/cancel`, token, {
      request_id: 'late-cancel',
    });
    expect(await json(again)).toMatchObject({ outcome: 'already_settled' });
    expect(cancels()).toHaveLength(1);
  });

  it('refuses a second ask on a busy child and a full result store', async () => {
    const limits = { runtime: { turns: 2, bytes: 1 << 30 }, host: { turns: 8192, bytes: 1 << 30 } };
    const { x, me, kid } = setup({ limits });
    const token = await x.tokenOf(me);
    await post(x, token, kid.id, {});
    await x.settle();
    const busy = await post(x, token, kid.id, {});
    expect(busy.status).toBe(409);
    expect(errorOf(await json(busy))).toBe('peer_busy');

    // Another child with two unread results: nothing can be reclaimed.
    const full = x.child(me);
    full.result(1, { status: 'running' });
    full.result(1, { status: 'completed', reply: 'a' });
    full.result(2, { status: 'running' });
    full.result(2, { status: 'completed', reply: 'b' });
    const before = x.written();
    const refused = await post(x, token, full.id, {});
    expect(refused.status).toBe(409);
    expect(await json(refused)).toEqual({
      error: { code: 'results_full', message: PEER_ROUTE_ERRORS.results_full.message },
    });
    expect(x.written()).toEqual(before);
  });

  it('refuses after the owner lowers the account or the chat, at admission and before the send', async () => {
    const { x, me, kid } = setup();
    const callerRuntime = x.launch(me);
    let token = (await x.attach(callerRuntime))!.token;
    // An account change rotates the grant of every chat on it, the caller's too.
    const refresh = async () => {
      await x.grants.settled();
      token = x.route(callerRuntime)!.token;
    };
    kid.ready = false;
    const held = await json(await post(x, token, kid.id, {}));
    await x.settle();
    // The caller may still call, but the child's account may no longer be started.
    x.accounts.setPeerSettings(x.account!.id, { peer_access: 'call_only' });
    await refresh();
    kid.ready = true;
    await x.drive(() => x.row(held.ask_id as string)!.status !== 'awaiting_ready');
    expect(x.row(held.ask_id as string)).toMatchObject({
      status: 'not_sent',
      error_code: 'account_peer_off',
    });
    expect(starts(x, kid.id)).toHaveLength(0);
    const refused = await post(x, token, kid.id, {});
    expect(errorOf(await json(refused))).toBe('account_peer_off');

    x.accounts.setPeerSettings(x.account!.id, { peer_access: 'full' });
    await refresh();
    kid.ready = false;
    const second = await json(await post(x, token, kid.id, {}));
    await x.settle();
    x.sessions.setPeerControl(kid.id, false);
    kid.ready = true;
    await x.drive(() => x.row(second.ask_id as string)!.status !== 'awaiting_ready');
    expect(x.row(second.ask_id as string)).toMatchObject({
      status: 'not_sent',
      error_code: 'peer_off',
    });
    expect(starts(x, kid.id)).toHaveLength(0);
    const off = await post(x, token, kid.id, {});
    expect(off.status).toBe(409);
    expect(errorOf(await json(off))).toBe('peer_off');
  });
});

describe('cancelling', () => {
  const cancel = (x: PeerAskWorld, token: string, askId: string, requestId: string) =>
    x.call('POST', `/asks/${askId}/cancel`, token, { request_id: requestId });
  const observe = async (x: PeerAskWorld, token: string, requestId: string) => {
    const response = await x.call('GET', `/requests/${requestId}`, token);
    return { status: response.status, body: await json(response) };
  };

  it('records every cancel id of an ask, so each observes what it did', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const askId = (await json(await post(x, token, kid.id, {}))).ask_id as string;
    await x.settle();
    expect(await json(await cancel(x, token, askId, 'first-cancel'))).toMatchObject({
      outcome: 'cancel_sent',
    });
    await x.settle();
    expect(await json(await cancel(x, token, askId, 'second-cancel'))).toMatchObject({
      outcome: 'already_settled',
    });
    expect(await observe(x, token, 'first-cancel')).toEqual({
      status: 200,
      body: { request_id: 'first-cancel', kind: 'cancel', ask_id: askId, outcome: 'cancel_sent' },
    });
    expect(await observe(x, token, 'second-cancel')).toEqual({
      status: 200,
      body: {
        request_id: 'second-cancel',
        kind: 'cancel',
        ask_id: askId,
        outcome: 'already_settled',
      },
    });
    expect(kid.requests.filter((request) => request.t === 'cancel-turn')).toHaveLength(1);
    // A cancel id is not an ask's: reusing it for an ask is a conflict.
    const reused = await post(x, token, kid.id, { request_id: 'second-cancel' });
    expect(errorOf(await json(reused))).toBe('request_conflict');
  });

  it('refuses a start that reuses an ask or cancel request id, creating nothing', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const askId = (await json(await post(x, token, kid.id, { request_id: 'ask-id' }))).ask_id;
    await x.settle();
    await cancel(x, token, askId as string, 'cancel-id');
    const create = vi.fn(async () => {
      throw new Error('A refused start must not create a chat');
    });
    const starts = new PeerStarts({
      sessions: x.sessions,
      accounts: x.accounts,
      profiles: x.profiles,
      links: x.links,
      events: x.events,
      adapters: { has: () => false, get: () => ({ id: 'none', displayName: 'None' }) as never },
      paths: { profilesDir: join(x.home, 'profiles') },
      service: { create },
      asks: x.asks,
    });
    const before = x.written();
    for (const requestId of ['ask-id', 'cancel-id'])
      await expect(
        starts.start(
          { profileId: x.profile.id, sessionId: me },
          peerStartRequestSchema.parse({ request_id: requestId, account: 'fixture' }),
        ),
      ).rejects.toMatchObject({ code: 'request_conflict' });
    expect(create).not.toHaveBeenCalled();
    expect(x.written()).toEqual(before);
    // So observing the id still names the ask, never a chat.
    expect((await observe(x, token, 'ask-id')).body).toMatchObject({ kind: 'ask' });
  });

  it('answers uncertain when the cancel reply is lost and never sends it again', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const askId = (await json(await post(x, token, kid.id, {}))).ask_id as string;
    await x.settle();
    kid.loseNextCancel = true;
    const lost = await cancel(x, token, askId, 'lost-cancel');
    expect(lost.status).toBe(409);
    expect(errorOf(await json(lost))).toBe('uncertain');
    const cancels = () => kid.requests.filter((request) => request.t === 'cancel-turn');
    expect(cancels()).toHaveLength(1);
    expect(x.row(askId)).toMatchObject({ cancellation_attempted: 1 });
    // Observing the lost id shows the cancel was attempted.
    expect((await observe(x, token, 'lost-cancel')).body).toMatchObject({
      kind: 'cancel',
      outcome: 'cancel_sent',
    });
    // The same id again, or a new one, sends nothing more.
    expect(await json(await cancel(x, token, askId, 'lost-cancel'))).toMatchObject({
      outcome: 'cancel_sent',
    });
    await cancel(x, token, askId, 'another-cancel');
    expect(cancels()).toHaveLength(1);
  });

  it('cancels an unsent ask in Puddle only, and it is never sent', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    kid.ready = false;
    const askId = (await json(await post(x, token, kid.id, {}))).ask_id as string;
    await x.settle();
    expect(await json(await cancel(x, token, askId, 'early-cancel'))).toMatchObject({
      outcome: 'cancelled_unsent',
    });
    expect(x.row(askId)).toMatchObject({ status: 'cancelled', turn: null });
    kid.ready = true;
    await x.drive(() => false, 20);
    expect(starts(x, kid.id)).toHaveLength(0);
    expect(kid.writes).toEqual([]);
    expect((await observe(x, token, 'early-cancel')).body).toMatchObject({
      kind: 'cancel',
      ask_id: askId,
      outcome: 'cancelled_unsent',
    });
  });
});

describe('asks left open by a daemon restart, until X26', () => {
  /** Stops the ask service as daemon shutdown does, and builds the next one. */
  async function restart(x: PeerAskWorld) {
    await x.asks.close();
    return x.makeAsks();
  }

  it('settles an open ask from its retained result when it is read', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const askId = (await json(await post(x, token, kid.id, {}))).ask_id as string;
    await x.settle();
    const asks = await restart(x);
    const caller = { profileId: x.profile.id, sessionId: me };
    kid.result(starts(x, kid.id)[0]!.turn!, { status: 'completed', reply: 'After the restart.' });
    expect(asks.view(caller, askId)).toMatchObject({
      status: 'completed',
      reply: 'After the restart.',
    });
    expect(starts(x, kid.id)).toHaveLength(1);
    // The child takes a new ask.
    asks.ask(caller, kid.id, { request_id: 'next-ask', prompt: 'Again.' });
    await asks.close();
  });

  it('settles a never sent ask not_sent and frees its child for a new ask', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    kid.ready = false;
    const askId = (await json(await post(x, token, kid.id, {}))).ask_id as string;
    await x.settle();
    const asks = await restart(x);
    const caller = { profileId: x.profile.id, sessionId: me };
    kid.ready = true;
    // Its prompt was never stored, so it can never be sent.
    expect(() =>
      asks.ask(caller, kid.id, { request_id: 'next-ask', prompt: 'Again.' }),
    ).not.toThrow();
    expect(x.row(askId)).toMatchObject({ status: 'not_sent', error_code: 'not_sent' });
    await asks.close();
  });

  it('settles an open ask past its deadline in Puddle only when it is read', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const askId = (await json(await post(x, token, kid.id, { deadline_seconds: 60 }))).ask_id;
    await x.settle();
    const asks = await restart(x);
    const caller = { profileId: x.profile.id, sessionId: me };
    expect(asks.view(caller, askId as string)).toMatchObject({ status: 'running' });
    await x.advance(61_000);
    expect(asks.view(caller, askId as string)).toMatchObject({
      status: 'deadline',
      error: 'deadline',
    });
    expect(kid.requests.filter((request) => request.t === 'cancel-turn')).toEqual([]);
    expect(kid.writes).toEqual([]);
    await asks.close();
  });

  it('does not count an open ask past its deadline against maxOpenAsks', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    await post(x, token, kid.id, { deadline_seconds: 60 });
    await x.settle();
    const asks = await restart(x);
    const caller = { profileId: x.profile.id, sessionId: me };
    x.profiles.patchSettings(x.profile.id, { peerLimits: { maxOpenAsks: 1 } });
    const other = x.child(me);
    expect(() => asks.ask(caller, other.id, { request_id: 'early', prompt: 'Hi.' })).toThrow(
      expect.objectContaining({ code: 'asks_exceeded' }),
    );
    await x.advance(61_000);
    expect(() => asks.ask(caller, other.id, { request_id: 'late', prompt: 'Hi.' })).not.toThrow();
    await asks.close();
  });
});

describe('the ask limits the owner may set', () => {
  it('takes any deadline while unset and caps it while set', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const day = await post(x, token, kid.id, { deadline_seconds: 86_400 });
    expect(day.status).toBe(202);
    expect((await json(day)).deadline_at).toBe(new Date(x.now() + 86_400_000).toISOString());

    x.profiles.patchSettings(x.profile.id, { peerLimits: { maxAskDeadline: 60 } });
    const second = x.child(me);
    const before = x.written();
    const long = await post(x, token, second.id, { deadline_seconds: 7_200 });
    expect(long.status).toBe(400);
    expect(errorOf(await json(long))).toBe('deadline_too_long');
    expect(x.written()).toEqual(before);
    const plain = await json(await post(x, token, second.id, {}));
    expect(plain.deadline_at).toBe(new Date(x.now() + 30 * 60_000).toISOString());

    x.profiles.patchSettings(x.profile.id, { peerLimits: { maxAskDeadline: 10 } });
    const third = x.child(me);
    const short = await json(await post(x, token, third.id, {}));
    expect(short.deadline_at).toBe(new Date(x.now() + 10 * 60_000).toISOString());
  });

  it('refuses an ask over maxAsksPerDay with 429 and Retry-After, writing nothing', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    x.profiles.patchSettings(x.profile.id, { peerLimits: { maxAsksPerDay: 1 } });
    await post(x, token, kid.id, {});
    await x.settle();
    kid.result(starts(x, kid.id)[0]!.turn!, { status: 'completed', reply: 'One.' });
    await x.settle();
    // An hour later the root's one ask of the day still holds the only place.
    await x.advance(60 * 60_000);
    const before = x.written();
    const refused = await post(x, token, kid.id, {});
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe(String(23 * 60 * 60));
    expect(await json(refused)).toEqual({
      error: { code: 'budget_exhausted', message: PEER_ROUTE_ERRORS.budget_exhausted.message },
    });
    expect(x.written()).toEqual(before);
    expect(starts(x, kid.id)).toHaveLength(1);
    x.profiles.patchSettings(x.profile.id, { peerLimits: { maxAsksPerDay: null } });
    expect((await post(x, token, kid.id, {})).status).toBe(202);
  });

  it('refuses a fifth open ask with maxOpenAsks 4 and takes it while unset', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const kids = [kid, x.child(me), x.child(me), x.child(me), x.child(me)];
    x.profiles.patchSettings(x.profile.id, { peerLimits: { maxOpenAsks: 4 } });
    for (const each of kids.slice(0, 4))
      expect((await post(x, token, each.id, {})).status).toBe(202);
    await x.settle();
    const fifth = await post(x, token, kids[4]!.id, {});
    expect(fifth.status).toBe(409);
    expect(errorOf(await json(fifth))).toBe('asks_exceeded');
    x.profiles.patchSettings(x.profile.id, { peerLimits: { maxOpenAsks: null } });
    expect((await post(x, token, kids[4]!.id, {})).status).toBe(202);
  });
});

describe('a child that holds an unsent prompt (X46, D36)', () => {
  /** Sends one ask that ends not_acknowledged, and leaves the child's control busy. */
  async function unsent(x: PeerAskWorld, token: string, kid: ReturnType<PeerAskWorld['child']>) {
    const askId = (await json(await post(x, token, kid.id, {}))).ask_id as string;
    await x.settle();
    kid.result(starts(x, kid.id).at(-1)!.turn!, {
      status: 'failed',
      error: TURN_ERRORS.notAcknowledged,
    });
    // The control keeps the child busy after a paste it never saw submitted.
    // No native turn ran, so the published status is still the idle composer's.
    kid.ready = false;
    kid.status = 'waiting_input';
    await x.settle();
    expect(x.row(askId)).toMatchObject({ status: 'failed', reason: 'not_acknowledged' });
    return askId;
  }

  const chatOf = async (x: PeerAskWorld, token: string, id: string) =>
    json(await x.call('GET', `/chats/${id}`, token));
  const listed = async (x: PeerAskWorld, token: string, id: string) =>
    (
      (await json(await x.call('GET', '/chats', token))).chats as Array<Record<string, unknown>>
    ).find((chat) => chat.chat_id === id);

  it('refuses the next ask at once with peer_prompt_unsent, writing no row, event or turn', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    await unsent(x, token, kid);
    const before = x.written();
    const sleeps = x.sleeps.length;
    const refused = await post(x, token, kid.id, {});
    expect(refused.status).toBe(409);
    expect(await json(refused)).toEqual({
      error: { code: 'peer_prompt_unsent', message: PEER_ROUTE_ERRORS.peer_prompt_unsent.message },
    });
    // At once: no readiness wait was started, so nothing waits 3 minutes.
    await x.settle();
    expect(x.sleeps.length).toBe(sleeps);
    expect(x.openSleeps()).toEqual([]);
    expect(x.written()).toEqual(before);
    expect(starts(x, kid.id)).toHaveLength(1);
    expect(kid.writes).toEqual([]);
  });

  it('shows unsent_prompt: true in status and chats only while the child holds it', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    expect(await chatOf(x, token, kid.id)).not.toHaveProperty('unsent_prompt');
    await unsent(x, token, kid);
    expect(await chatOf(x, token, kid.id)).toMatchObject({ unsent_prompt: true });
    expect(await listed(x, token, kid.id)).toMatchObject({ unsent_prompt: true });
    // A native turn ran (the owner sent the text, or typed another): ready again.
    kid.ready = true;
    expect(await chatOf(x, token, kid.id)).not.toHaveProperty('unsent_prompt');
    expect(await listed(x, token, kid.id)).not.toHaveProperty('unsent_prompt');
  });

  it('admits an ask, waiting as before, while the held prompt runs as a native turn', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    await unsent(x, token, kid);
    // The owner pressed Enter on the held paste (or the CLI submitted it late):
    // a native turn runs, and the control stays busy until it ends.
    kid.status = 'running';
    expect(await chatOf(x, token, kid.id)).not.toHaveProperty('unsent_prompt');
    expect(await listed(x, token, kid.id)).not.toHaveProperty('unsent_prompt');
    const accepted = await post(x, token, kid.id, {});
    expect(accepted.status).toBe(202);
    expect(await json(accepted)).toMatchObject({ status: 'awaiting_ready' });
    await x.settle();
    expect(starts(x, kid.id)).toHaveLength(1);
  });

  it('admits an ask as before once a native turn has run and the control is ready', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    await unsent(x, token, kid);
    expect((await post(x, token, kid.id, {})).status).toBe(409);
    kid.ready = true;
    const accepted = await post(x, token, kid.id, {});
    expect(accepted.status).toBe(202);
    await x.settle();
    expect(starts(x, kid.id)).toHaveLength(2);
  });

  it('admits an ask to a busy child whose last ask ended for another reason, and waits as before', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    const askId = (await json(await post(x, token, kid.id, {}))).ask_id as string;
    await x.settle();
    kid.result(starts(x, kid.id)[0]!.turn!, {
      status: 'failed',
      error: TURN_ERRORS.promptReplaced,
    });
    kid.ready = false;
    await x.settle();
    expect(x.row(askId)).toMatchObject({ reason: 'prompt_replaced' });
    const accepted = await post(x, token, kid.id, {});
    expect(accepted.status).toBe(202);
    expect(await json(accepted)).toMatchObject({ status: 'awaiting_ready' });
    expect(await chatOf(x, token, kid.id)).not.toHaveProperty('unsent_prompt');
  });

  it('admits an ask to the same chat on a new runtime, which holds no paste', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    await unsent(x, token, kid);
    // The chat was restarted: a new runtime, still starting its control.
    const next = x.connect(kid.id);
    next.ready = false;
    expect(await chatOf(x, token, kid.id)).not.toHaveProperty('unsent_prompt');
    expect((await post(x, token, kid.id, {})).status).toBe(202);
  });

  it('admits an ask while the child is not reconciled, since control_ready is not known', async () => {
    const { x, me, kid } = setup();
    const token = await x.tokenOf(me);
    await unsent(x, token, kid);
    kid.connected = false;
    expect((await post(x, token, kid.id, {})).status).toBe(202);
  });
});
