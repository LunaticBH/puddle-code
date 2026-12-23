/**
 * The owner taking a child over, and handing it back (peer agents X17, D21).
 * The owner's free input or his Resume takes over a chat another chat started:
 * its open ask settles `owner_took_over` in Puddle only, the child's grant is
 * revoked at once and later asks refuse. An answer to a question the child
 * waits on is not a takeover: the grant stays and the ask keeps going until
 * its turn ends. Hand back clears the takeover. Every clock is the test's own.
 */
import { randomUUID } from 'node:crypto';
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PEER_HAND_BACK_REFUSAL, type Session } from '@puddle/shared';
import { codex } from '../../src/agents/codex/index.js';
import { CODEX_TURN_ERRORS } from '../../src/agents/codex/turn-errors.js';
import { TURN_ERRORS } from '../../src/agents/turn-errors.js';
import { runtimeHasUnsettledTurn } from '../../src/db/stores/runtime-results/pending.js';
import type { RuntimeBinding } from '../../src/db/stores/runtimes.js';
import { sessionRoutes } from '../../src/http/routes/sessions.js';
import { ownerKeyed } from '../../src/peers/owner-keys.js';
import { PeerTakeover } from '../../src/peers/takeover.js';
import type { PortScanner } from '../../src/ports/scanner.js';
import type { RuntimeControls } from '../../src/runtime/controller/controls.js';
import type { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import type { SessionService } from '../../src/sessions/service.js';
import type { TranscriptService } from '../../src/sessions/transcript/service.js';
import { fakeAdapter, fixture, type Fixture } from '../helpers/daemon-fixtures.js';
import { peerAskWorld, type PeerAskWorld } from '../helpers/peer-ask-world.js';

const PORT = 40_541;
let world: PeerAskWorld | null = null;
const closers: Array<() => void> = [];
afterEach(async () => {
  while (closers.length) closers.pop()!();
  await world?.close();
  world = null;
});

function takeoverOf(x: PeerAskWorld) {
  return new PeerTakeover({
    links: x.links,
    asks: x.asks,
    grants: x.grants,
    events: x.events,
    sessions: x.sessions,
    pendingPrompt: (id) => x.pending.has(id),
    runtimes: x.runtimes,
    unsettledTurn: (runtimeId) => runtimeHasUnsettledTurn(x.db, runtimeId),
    now: x.now,
  });
}

async function setup(options: Parameters<typeof peerAskWorld>[1] = {}) {
  const x = peerAskWorld(PORT, options);
  world = x;
  const me = x.chat(x.root);
  const kid = x.child(me);
  const token = await x.tokenOf(me);
  // The child's own grant, on its live runtime.
  const childToken = (await x.attach(kid.runtimeId))!.token;
  const takeover = takeoverOf(x);
  const ask = async (prompt = 'Change the file.') => {
    const response = await x.call('POST', `/chats/${kid.id}/asks`, token, {
      request_id: randomUUID().replace(/-/g, '').slice(0, 24),
      prompt,
    });
    return response;
  };
  /** Sends one ask and returns its id and turn once sent. */
  const sent = async () => {
    const response = await ask();
    expect(response.status).toBe(202);
    const askId = ((await response.json()) as { ask_id: string }).ask_id;
    await x.settle();
    const turn = kid.requests.filter((request) => request.t === 'start-turn').at(-1)!.turn!;
    return { askId, turn };
  };
  const status = async (askId: string) =>
    ((await (await x.call('GET', `/asks/${askId}`, token)).json()) as { status: string }).status;
  /** Whether a token still opens the child's own route. */
  const opens = async (bearer: string) => (await x.call('GET', '/whoami', bearer)).status === 200;
  const link = () => x.links.get(kid.id)!;
  const events = (type: string) =>
    (
      x.db
        .prepare('SELECT session_id, payload FROM events WHERE type = ? ORDER BY id')
        .all(type) as Array<{ session_id: string; payload: string }>
    ).map((row) => ({ session_id: row.session_id, ...JSON.parse(row.payload) }));
  return { x, me, kid, token, childToken, takeover, ask, sent, status, opens, link, events };
}

const cancels = (kid: { requests: Array<{ t: string }> }) =>
  kid.requests.filter((request) => request.t === 'cancel-turn');

describe('the owner taking a child over', () => {
  it('a free keystroke settles the open ask owner_took_over in Puddle only, revokes the grant and refuses later asks', async () => {
    const o = await setup();
    const { askId, turn } = await o.sent();
    o.x.sessions.setStatus(o.kid.id, 'running');
    expect(await o.status(askId)).toBe('running');
    expect(await o.opens(o.childToken)).toBe(true);

    expect(o.takeover.ownerInput(o.kid.id)).toBe(true);
    // Synchronous: the token is dead before anything awaits.
    expect(await o.opens(o.childToken)).toBe(false);
    expect(o.x.row(askId)).toMatchObject({
      status: 'owner_took_over',
      error_code: 'owner_took_over',
      cancellation_attempted: 0,
    });
    // His own input ends the turn: nothing is written to the child.
    expect(o.kid.writes).toEqual([]);
    expect(cancels(o.kid)).toEqual([]);
    expect(o.link().owner_took_over_at).toBe(new Date(o.x.now()).toISOString());
    // No new grant follows while the takeover holds.
    await o.x.grants.settled();
    expect(o.x.route(o.kid.runtimeId)).toBeNull();
    // A later ask refuses.
    const refused = await o.ask();
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
      'owner_took_over',
    );
    // The turn ending on his input changes nothing.
    o.kid.result(turn, { status: 'interrupted', error: TURN_ERRORS.humanInput });
    await o.x.settle();
    expect(o.x.row(askId)).toMatchObject({ status: 'owner_took_over' });
    // Only the first keystroke takes over: the next ones change nothing.
    const at = o.link().owner_took_over_at;
    await o.x.advance(1_000);
    expect(o.takeover.ownerInput(o.kid.id)).toBe(false);
    expect(o.link().owner_took_over_at).toBe(at);
    // One event on each side, ids only.
    expect(o.events('peer_taken_over')).toEqual([
      { session_id: o.kid.id, by: 'input', caller_id: o.me },
      { session_id: o.me, by: 'input', chat_id: o.kid.id },
    ]);
  });

  it('a free keystroke while the child is idle takes it over with no ask open', async () => {
    const o = await setup();
    o.x.sessions.setStatus(o.kid.id, 'waiting_input');
    expect(o.takeover.ownerInput(o.kid.id)).toBe(true);
    expect(o.link().owner_took_over_at).not.toBeNull();
    expect(await o.opens(o.childToken)).toBe(false);
    expect((await o.ask()).status).toBe(409);
  });

  it('the owner’s Resume takes the child over', async () => {
    const o = await setup();
    const { askId } = await o.sent();
    // Even while the child waits on him: a Resume is never an answer.
    o.x.sessions.setStatus(o.kid.id, 'running');
    await o.status(askId);
    o.x.sessions.setStatus(o.kid.id, 'waiting_input');
    expect(await o.status(askId)).toBe('waiting_owner');
    expect(o.takeover.ownerResume(o.kid.id)).toBe(true);
    expect(o.x.row(askId)).toMatchObject({ status: 'owner_took_over' });
    expect(o.kid.writes).toEqual([]);
    expect(await o.opens(o.childToken)).toBe(false);
    expect((await o.ask()).status).toBe(409);
    expect(o.events('peer_taken_over')[0]).toMatchObject({ by: 'resume' });
  });

  it('never takes over a chat no other chat started', async () => {
    const o = await setup();
    expect(o.takeover.ownerInput(o.x.root)).toBe(false);
    expect(o.takeover.ownerResume(o.x.root)).toBe(false);
    expect(o.takeover.ownerInput(randomUUID())).toBe(false);
    expect(o.events('peer_taken_over')).toEqual([]);
  });

  it('a lone cursor key reads the same from the ask outcome and the takeover mark (X50 review)', async () => {
    const o = await setup();
    const { askId, turn } = await o.sent();
    o.x.sessions.setStatus(o.kid.id, 'running');
    expect(await o.status(askId)).toBe('running');
    // The session service marks a takeover only for a message `ownerKeyed`
    // counts. A bare Up is not one, yet the owner process counts it as his
    // input and ends the turn with the human input error.
    const up = '\x1b[A';
    if (ownerKeyed(up)) o.takeover.ownerInput(o.kid.id);
    o.kid.result(turn, { status: 'interrupted', error: TURN_ERRORS.humanInput });
    await o.x.settle();
    expect(o.link().owner_took_over_at).toBeNull();
    expect(o.x.row(askId)).toMatchObject({
      status: 'interrupted',
      error_code: 'interrupted',
      reason: 'input_interrupted',
    });
    expect(o.events('peer_taken_over')).toEqual([]);
    // The grant holds, so the caller's next ask is admitted.
    expect(await o.opens(o.childToken)).toBe(true);
    const next = await o.sent();
    // A key he pressed is marked, and the turn it ends reads owner_took_over
    // from its result too (the mark alone here, so the result decides).
    o.x.sessions.setStatus(o.kid.id, 'running');
    expect(await o.status(next.askId)).toBe('running');
    if (ownerKeyed('x')) o.x.links.markTakenOver(o.kid.id, new Date(o.x.now()));
    o.kid.result(next.turn, { status: 'interrupted', error: TURN_ERRORS.humanInput });
    await o.x.settle();
    expect(o.link().owner_took_over_at).not.toBeNull();
    expect(o.x.row(next.askId)).toMatchObject({ status: 'owner_took_over' });
  });
});

describe('an answer to the child’s question (D21)', () => {
  it('a keystroke while the child is waiting_owner (probable) settles owner_answered and keeps the grant', async () => {
    const o = await setup();
    const { askId, turn } = await o.sent();
    o.x.sessions.setStatus(o.kid.id, 'running');
    expect(await o.status(askId)).toBe('running');
    o.x.sessions.setStatus(o.kid.id, 'waiting_input');
    expect(await o.status(askId)).toBe('waiting_owner');

    expect(o.takeover.ownerInput(o.kid.id)).toBe(false);
    expect(o.link().owner_took_over_at).toBeNull();
    expect(await o.opens(o.childToken)).toBe(true);
    // The ask stays open until his answer ends the turn.
    o.x.sessions.setStatus(o.kid.id, 'running');
    expect(await o.status(askId)).toBe('running');
    o.kid.result(turn, { status: 'interrupted', error: TURN_ERRORS.humanInput });
    await o.x.settle();
    expect(o.x.row(askId)).toMatchObject({ status: 'owner_answered' });
    expect(o.kid.writes).toEqual([]);
    o.x.sessions.setStatus(o.kid.id, 'waiting_input');
    expect((await o.ask()).status).toBe(202);
    expect(o.events('peer_taken_over')).toEqual([]);
  });

  it('a keystroke at a dialogue no read saw, or at an open prompt, is an answer too', async () => {
    const o = await setup();
    const { askId, turn } = await o.sent();
    // The child went running and then to a dialogue between two reads: its
    // turn has not ended, so the idle status is a question.
    o.x.sessions.setStatus(o.kid.id, 'waiting_input');
    expect(o.x.row(askId)).toMatchObject({ child_busy: 0 });
    expect(o.takeover.ownerInput(o.kid.id)).toBe(false);
    o.kid.result(turn, { status: 'interrupted', error: TURN_ERRORS.humanInput });
    await o.x.settle();
    expect(o.x.row(askId)).toMatchObject({ status: 'owner_answered' });

    // An open prompt the adapter reports, with the child shown running.
    const second = await o.sent();
    o.x.sessions.setStatus(o.kid.id, 'running');
    o.x.pending.add(o.kid.id);
    expect(o.takeover.ownerInput(o.kid.id)).toBe(false);
    o.x.pending.delete(o.kid.id);
    o.kid.result(second.turn, { status: 'interrupted', error: TURN_ERRORS.humanInput });
    await o.x.settle();
    expect(o.x.row(second.askId)).toMatchObject({ status: 'owner_answered' });
    expect(o.link().owner_took_over_at).toBeNull();
    expect(await o.opens(o.childToken)).toBe(true);
  });

  it('a keystroke after the turn ended but before its result is stored reads as an answer, and the next one takes over', async () => {
    // X17 review: a Stop hook can set waiting_input before the turn result is
    // stored. With an open prompt unknown to the adapter, that gap reads as a
    // question, so the first keystroke there is an answer. Once the result is
    // stored the chat no longer waits on him, and his next key takes it over.
    const o = await setup();
    const { askId, turn } = await o.sent();
    o.x.sessions.setStatus(o.kid.id, 'running');
    await o.status(askId);
    o.x.sessions.setStatus(o.kid.id, 'waiting_input');
    expect(o.takeover.ownerInput(o.kid.id)).toBe(false);
    expect(o.link().owner_took_over_at).toBeNull();
    o.kid.result(turn, { status: 'completed', reply: 'Done.' });
    await o.x.settle();
    expect(o.x.row(askId)).toMatchObject({ status: 'completed' });
    expect(o.takeover.ownerInput(o.kid.id)).toBe(true);
    expect(o.link().owner_took_over_at).not.toBeNull();
    expect(await o.opens(o.childToken)).toBe(false);
    expect((await o.ask()).status).toBe(409);
  });

  it('a prompt/answer approve that keeps the turn leaves the ask open and the grant valid', async () => {
    // X29: on a runtime with promptAnswerKeepsTurn, an approve answers the
    // dialogue and the native turn runs on to its own end.
    const o = await setup();
    const { askId, turn } = await o.sent();
    o.x.sessions.setStatus(o.kid.id, 'running');
    await o.status(askId);
    o.x.sessions.setStatus(o.kid.id, 'waiting_input');
    expect(await o.status(askId)).toBe('waiting_owner');
    o.takeover.ownerAnswered(o.kid.id);
    o.x.sessions.setStatus(o.kid.id, 'running');
    expect(await o.status(askId)).toBe('running');
    expect(o.x.row(askId)).toMatchObject({ owner_waited: 1 });
    expect(await o.opens(o.childToken)).toBe(true);
    o.kid.result(turn, { status: 'completed', reply: 'Done.' });
    await o.x.settle();
    expect(o.x.row(askId)).toMatchObject({ status: 'completed' });
    expect(o.link().owner_took_over_at).toBeNull();
  });

  it('a prompt/answer deny, or an approve with no native turn, ends the ask owner_answered with no takeover', async () => {
    const o = await setup();
    for (let i = 0; i < 2; i++) {
      const { askId, turn } = await o.sent();
      // The answer reached the child before any read saw it running.
      o.takeover.ownerAnswered(o.kid.id);
      expect(o.x.row(askId)).toMatchObject({ owner_waited: 1 });
      // The deny, or the approve with no native turn running, ends the turn
      // as typed input does.
      o.kid.result(turn, { status: 'interrupted', error: TURN_ERRORS.humanInput });
      await o.x.settle();
      expect(o.x.row(askId)).toMatchObject({ status: 'owner_answered' });
      o.x.sessions.setStatus(o.kid.id, 'waiting_input');
    }
    expect(o.link().owner_took_over_at).toBeNull();
    expect(await o.opens(o.childToken)).toBe(true);
    expect(o.events('peer_taken_over')).toEqual([]);
  });

  it("reads Codex's own input text as input_interrupted and never as a takeover", async () => {
    const o = await setup({ turnFailureReasons: codex.turnFailureReasons });
    const { askId, turn } = await o.sent();
    o.kid.result(turn, { status: 'failed', error: CODEX_TURN_ERRORS.inputInterrupted });
    await o.x.settle();
    expect(o.x.row(askId)).toMatchObject({ status: 'failed', reason: 'input_interrupted' });
    expect(o.link().owner_took_over_at).toBeNull();
    expect(await o.opens(o.childToken)).toBe(true);
    o.x.sessions.setStatus(o.kid.id, 'waiting_input');
    expect((await o.ask()).status).toBe(202);
  });
});

describe('handing a child back', () => {
  it('clears the takeover, grants the child again and admits asks', async () => {
    const o = await setup();
    expect(o.takeover.ownerInput(o.kid.id)).toBe(true);
    await o.x.grants.settled();
    expect(o.x.route(o.kid.runtimeId)).toBeNull();

    expect(o.takeover.handBack(o.kid.id)).toBe(true);
    expect(o.link().owner_took_over_at).toBeNull();
    await o.x.grants.settled();
    const route = o.x.route(o.kid.runtimeId);
    expect(route).not.toBeNull();
    // A fresh token: the one the takeover revoked stays dead.
    expect(route!.token).not.toBe(o.childToken);
    expect(await o.opens(o.childToken)).toBe(false);
    expect(await o.opens(route!.token)).toBe(true);
    o.x.sessions.setStatus(o.kid.id, 'waiting_input');
    expect((await o.ask()).status).toBe(202);
    expect(o.events('peer_returned')).toEqual([
      { session_id: o.kid.id, caller_id: o.me },
      { session_id: o.me, chat_id: o.kid.id },
    ]);
    // The next free keystroke takes it over again.
    o.x.sessions.setStatus(o.kid.id, 'running');
    expect(o.takeover.ownerInput(o.kid.id)).toBe(true);
  });

  it('is idempotent on a chat not taken over, and refuses a chat no other chat started', async () => {
    const o = await setup();
    expect(o.takeover.handBack(o.kid.id)).toBe(false);
    expect(o.events('peer_returned')).toEqual([]);
    expect(await o.opens(o.childToken)).toBe(true);
    for (const id of [o.x.root, randomUUID()])
      expect(() => o.takeover.handBack(id)).toThrow(
        expect.objectContaining({
          status: PEER_HAND_BACK_REFUSAL.status,
          code: PEER_HAND_BACK_REFUSAL.code,
        }),
      );
  });
});

/** The daemon fixture with a launcher that records each launch and stops there. */
function serviceSetup(extra: Partial<Parameters<typeof fixture>[0]> = {}) {
  const calls: string[] = [];
  const peerTakeover = {
    ownerInput: vi.fn((id: string) => {
      calls.push(`input:${id}`);
      return true;
    }),
    ownerResume: vi.fn((id: string) => {
      calls.push(`resume:${id}`);
      return true;
    }),
    ownerAnswered: vi.fn((id: string) => {
      calls.push(`answered:${id}`);
    }),
    handBack: vi.fn((id: string) => {
      calls.push(`hand-back:${id}`);
      return true;
    }),
  };
  const launch = vi.fn<RuntimeLauncher['launch']>(async (_sessionId, command, opts = {}) => {
    command(undefined as never);
    opts.beforeIntent?.();
  });
  const f: Fixture = fixture({
    adapter: { ...fakeAdapter(), migrateSession: async () => {} },
    runtimeLauncher: {
      launch,
      accountEnvSupported: () => true,
      launchOptionsSupported: () => true,
      freshRefsSupported: () => true,
    } as unknown as RuntimeLauncher,
    peerTakeover,
    ...extra,
  });
  closers.push(() => {
    f.service.beginShutdown();
    f.onboarding.dispose();
  });
  const chat = (status: Session['status'] = 'running') =>
    f.stores.sessions.create({
      id: randomUUID(),
      project_id: f.ids.project,
      account_id: f.ids.account,
      worktree_path: realpathSync(f.repoPath),
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      kind: 'agent',
      agent_type: 'fake',
      title: null,
      skip_permissions: false,
      status,
    });
  /** As a chat stands after its owner exited: resumable on its exact conversation. */
  const stopped = (id: string) => {
    f.stores.sessions.setAgentSessionRef(id, 'exact-ref');
    writeFileSync(join(f.stores.accounts.get(f.ids.account).config_dir, 'conv-exact-ref'), '');
    f.stores.sessions.setStatus(id, 'exited');
  };
  return { f, calls, peerTakeover, chat, stopped };
}

describe('the session service', () => {
  it('passes the owner’s typing in the agent terminal, never terminal replies or a shell', () => {
    const { f, calls, chat } = serviceSetup();
    const run = chat();
    const changed = vi.fn();
    f.service.on('sessions-changed', changed);
    f.service.observeInput(run.id, '\x1b[I', 'agent');
    f.service.observeInput(run.id, '\x1b]11;rgb:0000/0000/0000\x07', 'agent');
    f.service.observeInput(run.id, 'ls\r', 'shell-1');
    expect(calls).toEqual([]);
    f.service.observeInput(run.id, 'h', 'agent');
    expect(calls).toEqual([`input:${run.id}`]);
    // A takeover changes the chat's peer object: the list is told.
    expect(changed).toHaveBeenCalled();
  });

  it('passes no scroll, click or bare cursor key, which still end the unattended mark', () => {
    const { f, calls, chat } = serviceSetup();
    const run = chat();
    const clear = vi.spyOn(f.stores.sessions, 'clearUnattended');
    const pointerOnly = [
      '\x1b[<64;10;5M', // SGR wheel up
      '\x1b[<65;10;5M\x1b[<65;10;6M', // SGR wheel down, twice
      '\x1b[<0;10;5M\x1b[<0;10;5m', // SGR click press and release
      '\x1b[M`*%', // legacy wheel up
      '\x1b[M #%\x1b[M##%', // legacy click press and release
      '\x1b[A\x1b[A\x1b[B', // wheel on the alternate screen, normal cursor mode
      '\x1bOA\x1bOB', // the same in application cursor mode
      '\x1b[1;5A', // a modified arrow
    ];
    for (const data of pointerOnly) f.service.observeInput(run.id, data, 'agent');
    expect(calls).toEqual([]);
    // The unattended mark still ends on them (A7): only the takeover is narrower.
    expect(clear).toHaveBeenCalledTimes(pointerOnly.length);
    f.service.observeInput(run.id, '\x1b[<64;10;5Mh', 'agent');
    expect(calls).toEqual([`input:${run.id}`]);
  });

  it('passes a printable key, Enter, Backspace or Escape', () => {
    for (const data of ['x', '\r', '\x7f', '\x1b', '\x03']) {
      const { f, calls, chat } = serviceSetup();
      const run = chat();
      f.service.observeInput(run.id, data, 'agent');
      expect(calls, JSON.stringify(data)).toEqual([`input:${run.id}`]);
    }
  });

  it('passes the owner’s Resume, and no other resume', async () => {
    const { f, calls, chat, stopped } = serviceSetup();
    const run = chat('exited');
    stopped(run.id);
    await f.service.resume(run.id);
    expect(calls).toEqual([]);
    stopped(run.id);
    await f.service.resume(run.id, { continuePending: true, byOwner: true });
    expect(calls).toEqual([`resume:${run.id}`]);
  });

  it('passes a prompt answer as an answer, never a takeover', async () => {
    const answerPrompt = vi.fn(async () => {});
    const { f, calls, chat } = serviceSetup({
      runtimeControls: { answerPrompt } as unknown as RuntimeControls,
    });
    const run = chat('waiting_input');
    vi.spyOn(f.stores.runtimes, 'ownerOf').mockReturnValue({
      runtime_id: 'runtime',
    } as RuntimeBinding);
    for (const choice of ['approve', 'deny'] as const)
      await f.service.answerPrompt(run.id, { prompt_id: randomUUID(), choice }, () => true);
    expect(calls).toEqual([`answered:${run.id}`, `answered:${run.id}`]);
    expect(answerPrompt).toHaveBeenCalledTimes(2);
  });

  it('a failing takeover never stops a keystroke, a Resume or an answer, and logs only its name', async () => {
    const answerPrompt = vi.fn(async () => {});
    const { f, peerTakeover, chat, stopped } = serviceSetup({
      runtimeControls: { answerPrompt } as unknown as RuntimeControls,
    });
    const full = Object.assign(new Error('database or disk is full'), { name: 'SqliteError' });
    const fail = () => {
      throw full;
    };
    peerTakeover.ownerInput.mockImplementation(fail);
    peerTakeover.ownerResume.mockImplementation(fail);
    peerTakeover.ownerAnswered.mockImplementation(fail);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const run = chat('waiting_input');
      expect(() => f.service.observeInput(run.id, 'h', 'agent')).not.toThrow();
      vi.spyOn(f.stores.runtimes, 'ownerOf').mockReturnValue({
        runtime_id: 'runtime',
      } as RuntimeBinding);
      await expect(
        f.service.answerPrompt(run.id, { prompt_id: randomUUID(), choice: 'approve' }, () => true),
      ).resolves.toEqual({ sent: true });
      vi.mocked(f.stores.runtimes.ownerOf).mockRestore();
      const ended = chat('exited');
      stopped(ended.id);
      await f.service.resume(ended.id, { continuePending: true, byOwner: true });
      expect(warn).toHaveBeenCalledTimes(3);
      for (const [line] of warn.mock.calls) {
        expect(line).toContain('SqliteError');
        expect(line).not.toContain('disk is full');
      }
    } finally {
      warn.mockRestore();
    }
  });

  it('hands a chat back and answers the chat', () => {
    const { f, calls, chat } = serviceSetup();
    const run = chat();
    const changed = vi.fn();
    f.service.on('sessions-changed', changed);
    expect(f.service.handBackPeer(run.id)).toMatchObject({ id: run.id });
    expect(calls).toEqual([`hand-back:${run.id}`]);
    expect(changed).toHaveBeenCalled();
  });

  it('answers 404 for an unknown chat before anything changes', () => {
    const { f, calls } = serviceSetup();
    expect(() => f.service.handBackPeer(randomUUID())).toThrow(
      expect.objectContaining({ status: 404 }),
    );
    expect(calls).toEqual([]);
  });
});

describe('the hand back route', () => {
  it('calls the service and answers the chat', async () => {
    const id = randomUUID();
    const handBackPeer = vi.fn(() => ({ id }) as Session);
    const app = new Hono();
    app.route(
      '/api/sessions',
      sessionRoutes({
        service: { handBackPeer } as unknown as SessionService,
        scanner: {} as unknown as PortScanner,
        transcripts: {} as unknown as Pick<TranscriptService, 'page'>,
      }),
    );
    const response = await app.request(`/api/sessions/${id}/peer/hand-back`, { method: 'POST' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id });
    expect(handBackPeer).toHaveBeenCalledWith(id);
  });
});
