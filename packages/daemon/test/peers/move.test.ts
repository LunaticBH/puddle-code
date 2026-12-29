import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import {
  DEFAULT_CONCURRENT_TEMPLATE,
  peerMoveCancelResponseSchema,
  peerMoveNoteResponseSchema,
  peerMoveRequestSchema,
  peerMoveResponseSchema,
  type PeerMoveRequest,
  type PeerStopOutcome,
  type SessionStatus,
} from '@puddle/shared';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { PeerLinkStore } from '../../src/db/stores/peer-links.js';
import { ApiError } from '../../src/http/errors.js';
import { agentPeerRoutes, PeerRouteError } from '../../src/http/routes/agent-peer/guard.js';
import { agentPeerMoveRoutes } from '../../src/http/routes/agent-peer/move.js';
import { sessionRoutes } from '../../src/http/routes/sessions.js';
import { PeerAsks, type PeerAdmission, type PeerAskCaller } from '../../src/peers/asks.js';
import { peerCreationCaller } from '../../src/peers/creation-caller.js';
import { PeerMoves } from '../../src/peers/move.js';
import { peerMoveMessage } from '../../src/peers/move-note.js';
import { peerTargetAllowed } from '../../src/peers/turn-caller.js';
import type { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import {
  disposeFixture,
  fakeAdapter,
  fixture,
  fixtureDatabase,
  type Fixture,
} from '../helpers/daemon-fixtures.js';

/**
 * Move (peer agents X16, roadmap 3.16, D19, D22). A chat schedules one move
 * of itself; it runs once after the chat's turn ends, as a continue through
 * migration (same agent, migratable sessions) or a hand over through managed
 * creation, with the briefing as the new chat's first exact ask. The session
 * service is the real one with a recorded runtime launcher. The migration
 * preflight is a recorder, since no runtime owner runs here.
 */
const fixtures: Fixture[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) disposeFixture(f);
});

const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const CATALOGUE = {
  models: [
    { value: 'sonnet', label: 'Sonnet' },
    { value: 'opus', label: 'Opus' },
  ],
  efforts: ['low', 'high'],
} as const;
/** Sonnet takes only high, Opus every listed effort. */
const SPLIT_CATALOGUE = {
  models: [
    { value: 'sonnet', label: 'Sonnet', efforts: ['high'] },
    { value: 'opus', label: 'Opus' },
  ],
  efforts: ['low', 'high'],
} as const;

interface SetupOptions {
  /** The moved chat's agent. */
  adapter?: Partial<AgentAdapter>;
  /** The second agent ('fake2'), always askable. */
  second?: Partial<AgentAdapter>;
  /** The source chat skips permission prompts. */
  sourceSkips?: boolean;
  /** The 'work' account (same agent as the chat) skips by default. */
  workSkips?: boolean;
  /** The host platform the move shapes and checks its message for. */
  platform?: NodeJS.Platform;
  /** What the agent's Windows launch would refuse in a continue's message. */
  continueRefusal?: (message: string, accountId: number) => string | null;
}

function setup(options: SetupOptions = {}) {
  const base = fakeAdapter();
  const prompts: Array<string | undefined> = [];
  const carry = vi.fn(() => 'carried' as const);
  const askable = {
    scriptedTurns: true,
    prepareLifecycleLaunch: () => Promise.reject(new Error('Not launched in this test')),
    prepareHeadlessLaunch: () => Promise.reject(new Error('Not launched in this test')),
    launchOptions: CATALOGUE,
  };
  const adapter: AgentAdapter = {
    ...base,
    ...askable,
    folderTrust: { read: () => 'accepted', readWithin: () => 'accepted', carry },
    launchArgs: (opts) => {
      prompts.push(opts.prompt);
      return base.launchArgs(opts);
    },
    ...options.adapter,
  } as AgentAdapter;
  const launch = vi.fn<RuntimeLauncher['launch']>(async () => {});
  const f = fixture({
    adapter,
    secondAgent: true,
    runtimeLauncher: { launch, launchOptionsSupported: () => true } as unknown as RuntimeLauncher,
  });
  fixtures.push(f);
  const second = f.adapters.get('fake2');
  const secondLaunchArgs = second.launchArgs.bind(second);
  Object.assign(second, {
    ...askable,
    folderTrust: { read: () => 'accepted', readWithin: () => 'accepted', carry },
    launchArgs: (opts: Parameters<AgentAdapter['launchArgs']>[0]) => {
      prompts.push(opts.prompt);
      return secondLaunchArgs(opts);
    },
    ...options.second,
  });
  const db = fixtureDatabase(f);
  const links = new PeerLinkStore(db);
  const { accounts, sessions, profiles, events } = f.stores;
  profiles.patchSettings(f.ids.profile, { peerControl: true, allowSkipPermissions: true });
  /** A logged-in account of the profile that peers may start on. */
  const account = (agent: string, label: string, skip = false, profile = f.ids.profile) => {
    const dir = f.paths.accountConfigDir(profile, agent, label);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'creds.json'), '{}');
    const made = accounts.create({
      profile_id: profile,
      agent_type: agent,
      label,
      config_dir: dir,
      skip_permissions_default: skip,
    });
    accounts.setLoggedIn(made.id, true);
    accounts.setPeerSettings(made.id, { peer_access: 'full' });
    return made.id;
  };
  accounts.setLoggedIn(f.ids.account, true);
  accounts.setPeerSettings(f.ids.account, { peer_access: 'full' });
  const work = account(adapter.id, 'work', options.workSkips ?? false);
  const other = f.stores.accounts.list(f.ids.profile).find((a) => a.agent_type === 'fake2')!.id;
  accounts.setLoggedIn(other, true);
  accounts.setPeerSettings(other, { peer_access: 'full' });

  let clock = NOW;
  const create = vi.fn((...args: Parameters<Fixture['service']['create']>) =>
    f.service.create(...args),
  );
  const preflight = {
    busy: false,
    reason: null as string | null,
    omitted: 0,
    processes: [] as Array<{ kind: string }>,
    fingerprint: 'f'.repeat(64),
  };
  const migrationPreflight = vi.fn(async () => preflight as never);
  // The real switch, without the preflight recheck the recorder cannot answer.
  const migrate = vi.fn(
    async (...[id, target, authorised, opts]: Parameters<Fixture['service']['migrate']>) => {
      const { expectedPreflight: _e, refuseInterruption: _r, ...rest } = opts ?? {};
      return f.service.migrate(id, target, authorised, rest);
    },
  );
  vi.spyOn(f.service, 'kill').mockImplementation(async (id) => {
    sessions.setStatus(id, 'exited');
    return f.service.get(id);
  });
  const admitted: Array<{
    caller: PeerAskCaller;
    chatId: string;
    text: string;
    requestId: string;
  }> = [];
  const asks = {
    gate: vi.fn(),
    admit: vi.fn((caller: PeerAskCaller, chatId: string, intent: PeerAdmission) => {
      const text = intent.compose('ask', () => null);
      intent.admitted?.({ ask_id: randomUUID() } as never);
      admitted.push({ caller, chatId, text, requestId: intent.requestId });
    }),
  };
  const briefing = vi.fn(async () => 'BRIEFING of the earlier chat');
  const stopSource = vi.fn(async (): Promise<PeerStopOutcome> => 'stopped');
  const moves = new PeerMoves({
    db,
    sessions,
    accounts,
    profiles,
    links,
    events,
    adapters: f.adapters,
    paths: f.paths,
    service: { create, migrate, migrationPreflight },
    asks,
    briefing,
    stopSource,
    now: () => clock,
    ...(options.platform ? { platform: options.platform } : {}),
    ...(options.continueRefusal ? { continueRefusal: options.continueRefusal } : {}),
  });

  /** A chat of the fixture's repository on `accountId`, mid-turn, created as the owner would. */
  const chat = async (accountId = f.ids.account, more: { skip?: boolean } = {}) => {
    const made = await f.service.create({
      project_id: f.ids.project,
      account_id: accountId,
      title: 'Main chat',
      separate_branch: false,
      separate_worktree: false,
      ...(more.skip ? { skip_permissions: true } : {}),
    });
    sessions.setAgentSessionRef(made.id, `ref-${made.id}`);
    sessions.setStatus(made.id, 'running');
    return made.id;
  };
  /** A child of `caller`, as a start writes it. */
  const child = (caller: string) => {
    const id = randomUUID();
    sessions.create(
      {
        id,
        project_id: f.ids.project,
        account_id: f.ids.account,
        worktree_path: f.repoPath,
        base_branch: 'main',
        branch: 'main',
        separate_branch: false,
        kind: 'agent',
        agent_type: adapter.id,
        title: null,
        skip_permissions: false,
      },
      undefined,
      peerCreationCaller(links, {
        kind: 'child',
        profileId: f.ids.profile,
        callerSessionId: caller,
        pattern: 'delegate',
        access: 'read',
        lifetime: 'caller',
        requestId: randomUUID(),
        intentDigest: 'a'.repeat(64),
      }),
    );
    return id;
  };

  const body = (more: Partial<PeerMoveRequest> & Record<string, unknown> = {}) =>
    peerMoveRequestSchema.parse({
      request_id: randomUUID(),
      account: String(work),
      note: 'Carry on with the parser.',
      ...more,
    });
  const move = (from: string, more: Parameters<typeof body>[0] = {}) =>
    moves.move({ profileId: f.ids.profile, sessionId: from }, body(more));
  const refusal = (from: string, more: Parameters<typeof body>[0] = {}) => {
    try {
      move(from, more);
      return null;
    } catch (error) {
      if (error instanceof PeerRouteError) return error.code;
      throw error;
    }
  };
  /** The chat's turn ends: its status says so, as the session service emits it. */
  const status = async (
    id: string,
    value: 'running' | 'waiting_input' | 'exited' | 'interrupted' | 'archived',
  ) => {
    sessions.setStatus(id, value);
    moves.statusChanged(id, value);
    await moves.idle();
  };
  const row = (id: string) => moves.store.get(id)!;
  const count = (table: string) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  return {
    f,
    db,
    adapter,
    links,
    launch,
    prompts,
    carry,
    create,
    migrate,
    migrationPreflight,
    preflight,
    admitted,
    asks,
    briefing,
    stopSource,
    moves,
    work,
    other,
    account,
    chat,
    child,
    move,
    refusal,
    status,
    row,
    count,
    setClock: (value: number) => {
      clock = value;
    },
  };
}

/** Claude Code's shape: sessions migrate between accounts of one agent. */
const migratable = (base = fakeAdapter()): Partial<AgentAdapter> => ({
  capabilities: { ...base.capabilities, migratableSessions: true },
  migrateSession: async () => {},
});
/** Codex's shape: askable with no launch prompt (X40), sessions that do not migrate. */
const codexLike: Partial<AgentAdapter> = { id: 'codex', promptlessAsk: 'test CLI 1.0, test run' };

describe('scheduling a move', () => {
  it('moves nothing before the turn ends, then runs once', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    const scheduled = t.move(root);
    expect(scheduled).toMatchObject({ kind: 'hand_over', status: 'pending', chat_id: root });
    await t.status(root, 'running');
    expect(t.create).not.toHaveBeenCalled();
    expect(t.row(scheduled.scheduled).status).toBe('pending');
    await t.status(root, 'waiting_input');
    expect(t.create).toHaveBeenCalledOnce();
    expect(t.row(scheduled.scheduled).status).toBe('done');
    await t.status(root, 'waiting_input');
    expect(t.create).toHaveBeenCalledOnce();
  });

  it('refuses a second pending move, writing nothing', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    t.move(root);
    expect(t.refusal(root)).toBe('move_pending');
    expect(t.count('peer_moves')).toBe(1);
  });

  it('refuses the chat its own account, and another profile’s account like a missing one', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    expect(t.refusal(root, { account: String(t.f.ids.account) })).toBe('same_chat');
    const elsewhere = t.f.stores.profiles.create({
      name: 'Elsewhere',
      branch_prefix: 'elsewhere/',
    }).id;
    const foreign = t.account('codex', 'elsewhere', false, elsewhere);
    expect(t.refusal(root, { account: 'elsewhere' })).toBe('account_unavailable');
    expect(t.refusal(root, { account: String(foreign) })).toBe('account_unavailable');
    expect(t.refusal(root, { account: 'nobody' })).toBe('account_unavailable');
    expect(t.count('peer_moves')).toBe(0);
  });

  it('refuses another move while one runs or waits to stop its source', async () => {
    const t = setup({ adapter: migratable() });
    const root = await t.chat();
    let release!: () => void;
    t.migrationPreflight.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return t.preflight as never;
    });
    const first = t.move(root);
    t.f.stores.sessions.setStatus(root, 'waiting_input');
    t.moves.statusChanged(root, 'waiting_input');
    expect(t.row(first.scheduled).status).toBe('running');
    expect(t.refusal(root, { account: String(t.other) })).toBe('move_pending');
    release();
    await t.moves.idle();
    expect(t.row(first.scheduled).status).toBe('done');

    const h = setup({ adapter: codexLike });
    const source = await h.chat();
    const stopping = h.move(source, { stop_source: true });
    await h.status(source, 'waiting_input');
    expect(h.row(stopping.scheduled).status).toBe('stopping_source');
    expect(h.refusal(source, { account: String(h.other) })).toBe('move_pending');
    expect(h.count('peer_moves')).toBe(1);
  });

  it('never runs a pending move when the chat stops or is interrupted: it is cancelled', async () => {
    for (const [adapter, ended] of [
      [migratable(), 'exited'],
      [codexLike, 'exited'],
      [migratable(), 'interrupted'],
      [codexLike, 'interrupted'],
    ] as const) {
      const t = setup({ adapter });
      const root = await t.chat();
      const scheduled = t.move(root);
      // An owner stop, a kill or a failed spawn all read as the chat ending.
      await t.status(root, ended);
      expect(t.migrationPreflight).not.toHaveBeenCalled();
      expect(t.migrate).not.toHaveBeenCalled();
      expect(t.create).not.toHaveBeenCalled();
      expect(t.row(scheduled.scheduled)).toMatchObject({
        status: 'cancelled',
        error_code: 'source_stopped',
      });
      expect(
        t.f.stores.events.list(root).find((event) => event.type === 'peer_move_done')?.payload,
      ).toMatchObject({ status: 'cancelled', error_code: 'source_stopped' });
      // A later resume and turn end run nothing.
      await t.status(root, 'running');
      await t.status(root, 'waiting_input');
      expect(t.migrate).not.toHaveBeenCalled();
      expect(t.create).not.toHaveBeenCalled();
    }
  });

  it('cancels a pending move when the chat is archived, and unarchiving runs nothing', async () => {
    const t = setup({ adapter: codexLike });
    t.f.service.on('status', (event: { session: string; status: SessionStatus }) =>
      t.moves.statusChanged(event.session, event.status),
    );
    const root = await t.chat();
    const scheduled = t.move(root);
    await t.f.service.archive(root);
    await t.moves.idle();
    expect(t.row(scheduled.scheduled)).toMatchObject({
      status: 'cancelled',
      error_code: 'source_archived',
    });
    await t.f.service.unarchive(root);
    await t.moves.idle();
    expect(t.create).not.toHaveBeenCalled();
    expect(t.row(scheduled.scheduled).status).toBe('cancelled');
  });

  it('answers a repeated request id with the first move', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    const sent = { request_id: 'move-once' };
    const first = t.move(root, sent);
    expect(t.move(root, sent)).toEqual(first);
    expect(t.refusal(root, { ...sent, note: 'Something else.' })).toBe('request_conflict');
  });
});

describe('a continue', () => {
  it('continues the same chat through migration with the new model and effort', async () => {
    const t = setup({ adapter: migratable() });
    const root = await t.chat();
    t.f.stores.sessions.setLaunchOptions(root, { model: 'opus', effort: 'low' });
    const scheduled = t.move(root, { model: 'sonnet', effort: 'high' });
    expect(scheduled).toMatchObject({ kind: 'continue', stops_source: true });
    expect(t.migrate).not.toHaveBeenCalled();
    await t.status(root, 'waiting_input');
    expect(t.migrate).toHaveBeenCalledOnce();
    expect(t.migrate.mock.calls[0]![3]).toEqual({
      expectedPreflight: 'f'.repeat(64),
      refuseInterruption: true,
      launchOptions: { model: 'sonnet', effort: 'high' },
      carryTrust: false,
      skip: 'target_account',
      prompt: peerMoveMessage(
        t.f.stores.accounts.get(t.f.ids.account).label,
        t.f.stores.accounts.get(t.work).label,
        'Carry on with the parser.',
        process.platform,
      ),
    });
    expect(t.f.service.get(root)).toMatchObject({
      account_id: t.work,
      agent_model: 'sonnet',
      agent_effort: 'high',
    });
    expect(t.row(scheduled.scheduled)).toMatchObject({ status: 'done', new_session_id: null });
    expect(t.create).not.toHaveBeenCalled();
    expect(t.carry).not.toHaveBeenCalled();
  });

  it('refuses --stop-source, and says it stops the source', async () => {
    const t = setup({ adapter: migratable() });
    const root = await t.chat();
    expect(t.refusal(root, { stop_source: true })).toBe('stop_source_unsupported');
    expect(t.count('peer_moves')).toBe(0);
    t.move(root);
    expect(
      t.f.stores.events.list(root).find((event) => event.type === 'peer_move_scheduled')?.payload,
    ).toMatchObject({ kind: 'continue', stops_source: true });
  });

  it('drops a continue that would interrupt processes, with its reason', async () => {
    const t = setup({ adapter: migratable() });
    const root = await t.chat();
    t.preflight.processes = [{ kind: 'process' }];
    const scheduled = t.move(root);
    await t.status(root, 'waiting_input');
    expect(t.migrate).not.toHaveBeenCalled();
    expect(t.row(scheduled.scheduled)).toMatchObject({
      status: 'dropped',
      error_code: 'processes_running',
    });
  });
});

describe('a continue keeps the chat and delivers its note (X51, D38)', () => {
  const label = (t: ReturnType<typeof setup>, id: number) => t.f.stores.accounts.get(id).label;

  it('launches with the chat’s stored model and effort when the move names neither', async () => {
    const t = setup({ adapter: migratable() });
    const root = await t.chat();
    t.f.stores.sessions.setLaunchOptions(root, { model: 'opus', effort: 'low' });
    const scheduled = t.move(root);
    // The reply says what the move named: nothing.
    expect(scheduled).toMatchObject({ model: null, effort: null });
    await t.status(root, 'waiting_input');
    expect(t.migrate.mock.calls[0]![3]).toMatchObject({
      launchOptions: { model: 'opus', effort: 'low' },
    });
    expect(t.f.service.get(root)).toMatchObject({
      account_id: t.work,
      agent_model: 'opus',
      agent_effort: 'low',
    });
    expect(t.launch.mock.calls.at(-1)![2]!.provider).toMatchObject({
      model: 'opus',
      effort: 'low',
    });
  });

  it('keeps the stored model when the move names only an effort', async () => {
    const t = setup({ adapter: migratable() });
    const root = await t.chat();
    t.f.stores.sessions.setLaunchOptions(root, { model: 'opus', effort: 'low' });
    t.move(root, { effort: 'high' });
    await t.status(root, 'waiting_input');
    expect(t.migrate.mock.calls[0]![3]).toMatchObject({
      launchOptions: { model: 'opus', effort: 'high' },
    });
    expect(t.f.service.get(root)).toMatchObject({ agent_model: 'opus', agent_effort: 'high' });
  });

  it('reads the stored pair when the move runs, not when it was scheduled', async () => {
    const t = setup({ adapter: migratable() });
    const root = await t.chat();
    t.move(root, { effort: 'high' });
    // The owner picks a model while the turn still runs.
    t.f.stores.sessions.setLaunchOptions(root, { model: 'sonnet', effort: null });
    await t.status(root, 'waiting_input');
    expect(t.migrate.mock.calls[0]![3]).toMatchObject({
      launchOptions: { model: 'sonnet', effort: 'high' },
    });
  });

  it('passes exactly one message, the wrapped note, as the switch’s prompt', async () => {
    const t = setup({ adapter: migratable() });
    const root = await t.chat();
    const launches = t.launch.mock.calls.length;
    const note = 'Now write the tests for the parser.\nThen run them.';
    t.move(root, { note });
    await t.status(root, 'waiting_input');
    const prompt = t.migrate.mock.calls[0]![3]!.prompt!;
    // The message of this host: a fixed sentence naming both accounts by label, then the note.
    expect(prompt).toBe(
      peerMoveMessage(label(t, t.f.ids.account), label(t, t.work), note, process.platform),
    );
    expect(prompt).toMatch(/^\[Puddle\] This chat moved itself /);
    // One launch on the target, carrying that message and nothing else: no
    // profile continue message beside it.
    expect(t.launch.mock.calls.slice(launches).map((call) => call[2]!.provider)).toEqual([
      expect.objectContaining({ prompt, resume_ref: `ref-${root}` }),
    ]);
  });

  it('delivers a note that begins with "-", because the message starts with a fixed sentence', async () => {
    const t = setup({ adapter: migratable() });
    const root = await t.chat();
    const scheduled = t.move(root, { note: '--resume something else' });
    await t.status(root, 'waiting_input');
    expect(t.row(scheduled.scheduled)).toMatchObject({ status: 'done', error_code: null });
    const prompt = t.migrate.mock.calls[0]![3]!.prompt!;
    expect(prompt.startsWith('[Puddle] ')).toBe(true);
    expect(prompt.endsWith('--resume something else')).toBe(true);
    expect(t.launch.mock.calls.at(-1)![2]!.provider!.prompt).toBe(prompt);
  });

  it('shapes the message per host: the note on its own lines, or one line on Windows', () => {
    const note = 'First step.\n\n  - second step\nthird';
    const head =
      '[Puddle] This chat moved itself from the account labelled main to the account ' +
      'labelled second one. The note it left for itself follows.';
    expect(peerMoveMessage('main', 'second one', note, 'linux')).toBe(`${head}\n${note}`);
    expect(peerMoveMessage('main', 'second one', note, 'darwin')).toBe(`${head}\n${note}`);
    // A Windows host refuses a line break in the resumed agent's first message.
    expect(peerMoveMessage('main', 'second one', note, 'win32')).toBe(
      `${head} First step. - second step third`,
    );
    // Labels lose what a header or cmd.exe cannot carry.
    expect(peerMoveMessage('a "b" 50%!', 'c\nd', 'x', 'win32')).toMatch(
      /^\[Puddle\] This chat moved itself from the account labelled a b 50 to the account labelled c ?d\. /,
    );
  });

  it('refuses at move a note that cannot fit a Windows command line, recording nothing', async () => {
    const t = setup({ adapter: migratable(), platform: 'win32' });
    const root = await t.chat();
    // Under the 16 KiB note limit, but every quote doubles when it is quoted.
    const note = 'x' + '"'.repeat(13_000);
    expect(t.refusal(root, { note })).toBe('prompt_too_large');
    expect(t.count('peer_moves')).toBe(0);
    expect(t.f.stores.events.list(root).some((e) => e.type === 'peer_move_scheduled')).toBe(false);
    // The same note fits a POSIX host's exec limits, as a switch by hand does.
    const posix = setup({ adapter: migratable(), platform: 'linux' });
    expect(posix.move(await posix.chat(), { note }).status).toBe('pending');
  });

  it('refuses at move what the Windows launch of the agent cannot carry, recording nothing', async () => {
    const refusal = vi.fn((_message: string, _account: number): string | null => 'no percent');
    const t = setup({ adapter: migratable(), platform: 'win32', continueRefusal: refusal });
    const root = await t.chat();
    expect(t.refusal(root, { note: 'Use 50% of the budget.' })).toBe('invalid_request');
    expect(refusal).toHaveBeenCalledWith(expect.stringContaining('Use 50% of the budget.'), t.work);
    expect(t.count('peer_moves')).toBe(0);
    refusal.mockReturnValue(null);
    expect(t.move(root, { note: 'Carry on.' }).status).toBe('pending');
  });

  it('runs a named model on its default effort when the model does not take the kept one', async () => {
    const t = setup({ adapter: { ...migratable(), launchOptions: SPLIT_CATALOGUE } });
    const root = await t.chat();
    t.f.stores.sessions.setLaunchOptions(root, { model: 'opus', effort: 'low' });
    // Not refused: an effort the move did not name is kept only where it can work.
    const scheduled = t.move(root, { model: 'sonnet' });
    expect(scheduled.status).toBe('pending');
    await t.status(root, 'waiting_input');
    expect(t.row(scheduled.scheduled)).toMatchObject({ status: 'done', error_code: null });
    expect(t.migrate.mock.calls[0]![3]).toMatchObject({
      launchOptions: { model: 'sonnet', effort: null },
    });
    expect(t.f.service.get(root)).toMatchObject({ agent_model: 'sonnet' });
    expect(t.f.service.get(root).agent_effort ?? null).toBeNull();
  });

  it('keeps the stored effort with a named model that takes it', async () => {
    const t = setup({ adapter: { ...migratable(), launchOptions: SPLIT_CATALOGUE } });
    const root = await t.chat();
    t.f.stores.sessions.setLaunchOptions(root, { model: 'opus', effort: 'high' });
    t.move(root, { model: 'sonnet' });
    await t.status(root, 'waiting_input');
    expect(t.migrate.mock.calls[0]![3]).toMatchObject({
      launchOptions: { model: 'sonnet', effort: 'high' },
    });
  });

  it('still refuses at move an effort the move names that the model does not take', async () => {
    const t = setup({ adapter: { ...migratable(), launchOptions: SPLIT_CATALOGUE } });
    const root = await t.chat();
    t.f.stores.sessions.setLaunchOptions(root, { model: 'opus', effort: 'high' });
    expect(t.refusal(root, { model: 'sonnet', effort: 'low' })).toBe('effort_unsupported');
    // A named effort with the kept model is checked against that model.
    t.f.stores.sessions.setLaunchOptions(root, { model: 'sonnet', effort: null });
    expect(t.refusal(root, { effort: 'low' })).toBe('effort_unsupported');
    expect(t.count('peer_moves')).toBe(0);
  });
});

describe('a hand over keeps the stored choice only for the same agent (X51)', () => {
  it('keeps the source’s stored model and effort on another account of the same agent', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    t.f.stores.sessions.setLaunchOptions(root, { model: 'opus', effort: 'low' });
    const kept = t.move(root);
    await t.status(root, 'waiting_input');
    expect(t.f.service.get(t.row(kept.scheduled).new_session_id!)).toMatchObject({
      account_id: t.work,
      agent_model: 'opus',
      agent_effort: 'low',
    });
    const t2 = setup({ adapter: codexLike });
    const source = await t2.chat();
    t2.f.stores.sessions.setLaunchOptions(source, { model: 'opus', effort: 'low' });
    const effortOnly = t2.move(source, { effort: 'high' });
    await t2.status(source, 'waiting_input');
    expect(t2.f.service.get(t2.row(effortOnly.scheduled).new_session_id!)).toMatchObject({
      agent_model: 'opus',
      agent_effort: 'high',
    });
  });

  it('runs a named model on its default effort when it does not take the source’s', async () => {
    const t = setup({ adapter: { ...codexLike, launchOptions: SPLIT_CATALOGUE } });
    const root = await t.chat();
    t.f.stores.sessions.setLaunchOptions(root, { model: 'opus', effort: 'low' });
    const scheduled = t.move(root, { model: 'sonnet' });
    await t.status(root, 'waiting_input');
    const created = t.f.service.get(t.row(scheduled.scheduled).new_session_id!);
    expect(created).toMatchObject({ account_id: t.work, agent_model: 'sonnet' });
    expect(created.agent_effort ?? null).toBeNull();
  });

  it('uses the target account’s default on another agent, as before', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    t.f.stores.sessions.setLaunchOptions(root, { model: 'opus', effort: 'low' });
    const scheduled = t.move(root, { account: String(t.other) });
    await t.status(root, 'waiting_input');
    const created = t.f.service.get(t.row(scheduled.scheduled).new_session_id!);
    expect(created.account_id).toBe(t.other);
    expect(created.agent_model ?? null).toBeNull();
    expect(created.agent_effort ?? null).toBeNull();
    // The briefing and note still arrive as the first exact ask, unchanged.
    expect(t.admitted[0]!.text).toBe('BRIEFING of the earlier chat\n\nCarry on with the parser.');
  });
});

describe('a hand over', () => {
  it('hands Codex over to a new Codex chat that keeps the move’s model and effort on every resume', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    const scheduled = t.move(root, { model: 'sonnet', effort: 'high' });
    await t.status(root, 'waiting_input');
    const created = t.row(scheduled.scheduled).new_session_id!;
    expect(t.f.service.get(created)).toMatchObject({
      account_id: t.work,
      agent_model: 'sonnet',
      agent_effort: 'high',
    });
    t.f.stores.sessions.setAgentSessionRef(created, 'exact-ref');
    writeFileSync(join(t.f.stores.accounts.get(t.work).config_dir, 'conv-exact-ref'), '');
    for (const round of [1, 2]) {
      t.f.stores.sessions.setStatus(created, 'exited');
      await t.f.service.resume(created);
      expect(t.launch.mock.calls.at(-1)![2]!.provider, `resume ${round}`).toMatchObject({
        resume_ref: 'exact-ref',
        model: 'sonnet',
        effort: 'high',
      });
    }
  });

  it('launches Codex with no prompt and sends the briefing and note as the first exact ask', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    const launches = t.launch.mock.calls.length;
    const prompts = t.prompts.length;
    const scheduled = t.move(root);
    await t.status(root, 'waiting_input');
    const created = t.row(scheduled.scheduled).new_session_id!;
    const [input, mode, , creation, options] = t.create.mock.calls[0]!;
    expect(input).not.toHaveProperty('prompt');
    expect(input).toMatchObject({ join_worktree: t.f.repoPath, account_id: t.work });
    expect(mode).toBe('interactive');
    expect(creation).toBeDefined();
    expect(options).toEqual({ unattended: true, launchNote: 'omit' });
    expect(t.launch.mock.calls.length).toBe(launches + 1);
    expect(t.prompts.slice(prompts)).toEqual([undefined]);
    expect(t.admitted).toEqual([
      {
        caller: { profileId: t.f.ids.profile, sessionId: root },
        chatId: created,
        requestId: `move-${scheduled.scheduled}`,
        text: expect.stringContaining('BRIEFING of the earlier chat\n\nCarry on with the parser.'),
      },
    ]);
    // Launched with no prompt, so the folder note leads the first ask.
    expect(t.admitted[0]!.text.startsWith(DEFAULT_CONCURRENT_TEMPLATE.slice(0, 40))).toBe(true);
    expect(t.row(scheduled.scheduled).briefing_ask_id).not.toBeNull();
  });

  it('hands Codex over to Claude with the join note alone as its launch prompt', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    const prompts = t.prompts.length;
    const scheduled = t.move(root, { account: String(t.other) });
    expect(scheduled.kind).toBe('hand_over');
    await t.status(root, 'waiting_input');
    expect(t.create.mock.calls[0]![4]).toEqual({ unattended: true });
    expect(t.prompts.slice(prompts)).toEqual([DEFAULT_CONCURRENT_TEMPLATE]);
    expect(t.admitted[0]!.text).toBe('BRIEFING of the earlier chat\n\nCarry on with the parser.');
  });

  it('hands Codex over to Claude with the move’s model and effort, kept on every resume', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    const scheduled = t.move(root, { account: String(t.other), model: 'opus', effort: 'low' });
    await t.status(root, 'waiting_input');
    const created = t.row(scheduled.scheduled).new_session_id!;
    expect(t.f.service.get(created)).toMatchObject({
      account_id: t.other,
      agent_type: 'fake2',
      agent_model: 'opus',
      agent_effort: 'low',
    });
    expect(t.launch.mock.calls.at(-1)![2]!.provider).toMatchObject({
      model: 'opus',
      effort: 'low',
    });
    t.f.stores.sessions.setAgentSessionRef(created, 'claude-ref');
    writeFileSync(join(t.f.stores.accounts.get(t.other).config_dir, 'conv-claude-ref'), '');
    for (const round of [1, 2]) {
      t.f.stores.sessions.setStatus(created, 'exited');
      await t.f.service.resume(created);
      expect(t.launch.mock.calls.at(-1)![2]!.provider, `resume ${round}`).toMatchObject({
        resume_ref: 'claude-ref',
        model: 'opus',
        effort: 'low',
      });
    }
  });

  it('commits the new chat’s peer_links row with the session, under the original root', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    let linkedAtLaunch: unknown = 'unset';
    const scheduled = t.move(root);
    t.launch.mockImplementationOnce(async (sessionId) => {
      linkedAtLaunch = t.links.get(sessionId);
    });
    await t.status(root, 'waiting_input');
    const created = t.row(scheduled.scheduled).new_session_id!;
    expect(linkedAtLaunch).toMatchObject({ session_id: created, kind: 'move' });
    expect(t.links.get(created)).toMatchObject({
      kind: 'move',
      caller_session_id: null,
      root_session_id: root,
      depth: 0,
    });
  });

  it('never copies skip from the source: it follows the target account', async () => {
    const off = setup({ adapter: codexLike });
    const skipping = await off.chat(off.account(off.adapter.id, 'skipper', true), { skip: true });
    off.move(skipping);
    await off.status(skipping, 'waiting_input');
    expect(off.create.mock.calls[0]![0]).not.toHaveProperty('skip_permissions');
    const on = setup({ adapter: codexLike, workSkips: true });
    const plain = await on.chat();
    on.move(plain);
    await on.status(plain, 'waiting_input');
    expect(on.create.mock.calls[0]![0]).toMatchObject({ skip_permissions: true });
  });

  it('writes no folder trust', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    t.move(root);
    await t.status(root, 'waiting_input');
    expect(t.carry).not.toHaveBeenCalled();
  });

  it('passes the source’s children with --take-children in one update, and keeps them without', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    const kids = [t.child(root), t.child(root)];
    const scheduled = t.move(root, { take_children: true });
    await t.status(root, 'waiting_input');
    const created = t.row(scheduled.scheduled).new_session_id!;
    for (const kid of kids) expect(t.links.get(kid)!.caller_session_id).toBe(created);
    const keep = setup({ adapter: codexLike });
    const source = await keep.chat();
    const kid = keep.child(source);
    keep.move(source);
    await keep.status(source, 'waiting_input');
    expect(keep.links.get(kid)!.caller_session_id).toBe(source);
  });

  it('stops the source with --stop-source only after the new chat runs', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    const scheduled = t.move(root, { stop_source: true });
    expect(scheduled.stops_source).toBe(true);
    await t.status(root, 'waiting_input');
    const created = t.row(scheduled.scheduled).new_session_id!;
    expect(t.row(scheduled.scheduled).status).toBe('stopping_source');
    expect(t.stopSource).not.toHaveBeenCalled();
    await t.status(created, 'running');
    expect(t.stopSource).toHaveBeenCalledOnce();
    expect(t.stopSource.mock.calls[0]!.slice(0, 2)).toEqual([root, root]);
    expect(t.row(scheduled.scheduled).status).toBe('done');
  });

  it('reads moves on another chat’s status through an index, never by scanning every move', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    const bystander = await t.chat();
    t.move(root, { stop_source: true });
    await t.status(root, 'waiting_input');
    const read: string[] = [];
    const prepare = t.db.prepare.bind(t.db);
    const spy = vi.spyOn(t.db, 'prepare').mockImplementation((sql: string) => {
      if (/peer_moves/.test(sql)) read.push(sql);
      return prepare(sql);
    });
    for (const value of ['running', 'waiting_input'] as const)
      t.moves.statusChanged(bystander, value);
    spy.mockRestore();
    expect(read.length).toBeGreaterThan(0);
    for (const sql of read) {
      const plan = (
        t.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(
          ...sql
            .split('?')
            .slice(1)
            .map(() => 'x'),
        ) as {
          detail: string;
        }[]
      ).map((row) => row.detail);
      expect(plan.join('; '), sql).not.toMatch(/SCAN peer_moves/);
    }
  });

  it('records a refused or uncertain source stop as failed, and never sends it again', async () => {
    for (const [outcome, code] of [
      ['not_stopped', 'stop_refused'],
      ['stop_sent', 'stop_uncertain'],
    ] as const) {
      const t = setup({ adapter: codexLike });
      t.stopSource.mockResolvedValue(outcome);
      const root = await t.chat();
      const scheduled = t.move(root, { stop_source: true });
      await t.status(root, 'waiting_input');
      const created = t.row(scheduled.scheduled).new_session_id!;
      await t.status(created, 'running');
      expect(t.row(scheduled.scheduled)).toMatchObject({
        status: 'failed',
        error_code: code,
        new_session_id: created,
      });
      expect(
        t.f.stores.events.list(root).find((event) => event.type === 'peer_move_done')?.payload,
      ).toMatchObject({ status: 'failed', error_code: code, new_chat_id: created });
      await t.status(created, 'waiting_input');
      expect(t.stopSource).toHaveBeenCalledOnce();
    }
  });

  it('records a failure and never retries it', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    const scheduled = t.move(root);
    // A live child fills the live limit the owner sets after scheduling.
    t.f.stores.sessions.setStatus(t.child(root), 'running');
    t.f.stores.profiles.patchSettings(t.f.ids.profile, { peerLimits: { maxLive: 1 } });
    await t.status(root, 'waiting_input');
    expect(t.row(scheduled.scheduled)).toMatchObject({
      status: 'failed',
      error_code: 'profile_peers_exceeded',
      new_session_id: null,
    });
    const sessions = t.count('sessions');
    t.f.stores.profiles.patchSettings(t.f.ids.profile, { peerLimits: { maxLive: null } });
    await t.status(root, 'running');
    await t.status(root, 'waiting_input');
    expect(t.count('sessions')).toBe(sessions);
    expect(t.admitted).toEqual([]);
  });
});

describe('the owner’s cancel', () => {
  it('cancels a pending move, which then never runs', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    const scheduled = t.move(root);
    expect(t.moves.cancel(root, scheduled.scheduled)).toEqual({
      move_id: scheduled.scheduled,
      cancelled: true,
      status: 'cancelled',
    });
    await t.status(root, 'waiting_input');
    expect(t.create).not.toHaveBeenCalled();
  });

  it('answers the owner’s cancel route, and 404 for another chat’s move', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    const other = await t.chat();
    const scheduled = t.move(root);
    const app = new Hono();
    app.onError((err, c) =>
      err instanceof ApiError
        ? c.json({ error: { code: err.code } }, err.status as 404)
        : c.json({ error: { code: 'internal' } }, 500),
    );
    app.route(
      '/api/sessions',
      sessionRoutes({
        service: t.f.service,
        scanner: t.f.scanner,
        transcripts: { page: async () => ({}) as never },
        peerMoves: t.moves,
      }),
    );
    const cancel = (chat: string) =>
      app.request(`/api/sessions/${chat}/peer/move/cancel`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ move_id: scheduled.scheduled }),
      });
    expect((await cancel(other)).status).toBe(404);
    expect(t.row(scheduled.scheduled).status).toBe('pending');
    const response = await cancel(root);
    expect(response.status).toBe(200);
    expect(peerMoveCancelResponseSchema.parse(await response.json())).toEqual({
      move_id: scheduled.scheduled,
      cancelled: true,
      status: 'cancelled',
    });
  });

  it('answers the owner’s note route with the move’s note, and 404 for another chat’s move (X22)', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    const other = await t.chat();
    const scheduled = t.move(root);
    const app = new Hono();
    app.onError((err, c) =>
      err instanceof ApiError
        ? c.json({ error: { code: err.code } }, err.status as 404)
        : c.json({ error: { code: 'internal' } }, 500),
    );
    app.route(
      '/api/sessions',
      sessionRoutes({
        service: t.f.service,
        scanner: t.f.scanner,
        transcripts: { page: async () => ({}) as never },
        peerMoves: t.moves,
      }),
    );
    const note = (chat: string, move: string) =>
      app.request(`/api/sessions/${chat}/peer/move/${move}/note`);
    const missing = await note(other, scheduled.scheduled);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: { code: 'move_not_found' } });
    expect((await note(root, randomUUID())).status).toBe(404);
    const response = await note(root, scheduled.scheduled);
    expect(response.status).toBe(200);
    expect(peerMoveNoteResponseSchema.parse(await response.json())).toEqual({
      move_id: scheduled.scheduled,
      note: t.row(scheduled.scheduled).note,
    });
    // Reading it changes nothing and writes no event.
    expect(t.row(scheduled.scheduled).status).toBe('pending');
  });

  it('cancels a continue during its preflight, before anything stops', async () => {
    const t = setup({ adapter: migratable() });
    const root = await t.chat();
    let release!: () => void;
    t.migrationPreflight.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return t.preflight as never;
    });
    const scheduled = t.move(root);
    t.f.stores.sessions.setStatus(root, 'waiting_input');
    t.moves.statusChanged(root, 'waiting_input');
    expect(t.row(scheduled.scheduled).status).toBe('running');
    expect(t.moves.cancel(root, scheduled.scheduled)).toEqual({
      move_id: scheduled.scheduled,
      cancelled: true,
      status: 'cancelled',
    });
    release();
    await t.moves.idle();
    expect(t.migrate).not.toHaveBeenCalled();
    expect(t.row(scheduled.scheduled).status).toBe('cancelled');
    expect(t.f.service.get(root).account_id).toBe(t.f.ids.account);
  });

  it('refuses to cancel a continue once its switch has begun', async () => {
    const t = setup({ adapter: migratable() });
    const root = await t.chat();
    let release!: () => void;
    const migrate = t.migrate.getMockImplementation()!;
    t.migrate.mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => (release = resolve));
      return migrate(...args);
    });
    const scheduled = t.move(root);
    t.f.stores.sessions.setStatus(root, 'waiting_input');
    t.moves.statusChanged(root, 'waiting_input');
    await vi.waitFor(() => expect(t.migrate).toHaveBeenCalledOnce());
    expect(t.moves.cancel(root, scheduled.scheduled)).toMatchObject({
      cancelled: false,
      status: 'running',
    });
    release();
    await t.moves.idle();
    expect(t.row(scheduled.scheduled).status).toBe('done');
  });

  it('cancels a waiting source stop, which keeps the source', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    const scheduled = t.move(root, { stop_source: true });
    await t.status(root, 'waiting_input');
    expect(t.moves.cancel(root, scheduled.scheduled).cancelled).toBe(true);
    await t.status(t.row(scheduled.scheduled).new_session_id!, 'running');
    expect(t.stopSource).not.toHaveBeenCalled();
  });
});

describe('the briefing’s authority', () => {
  it('lets the moved chat send exactly its briefing to the new chat, and nothing else', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    const scheduled = t.move(root);
    await t.status(root, 'waiting_input');
    const created = t.row(scheduled.scheduled).new_session_id!;
    const deps = { ...t.f.stores, links: t.links, db: t.db };
    const caller = { profileId: t.f.ids.profile, sessionId: root };
    expect(() =>
      peerTargetAllowed(deps, caller, created, `move-${scheduled.scheduled}`),
    ).not.toThrow();
    expect(() => peerTargetAllowed(deps, caller, created, 'another-ask')).toThrow(
      expect.objectContaining({ code: 'unknown_chat' }),
    );
    expect(() => peerTargetAllowed(deps, caller, created)).toThrow(
      expect.objectContaining({ code: 'unknown_chat' }),
    );
  });
});

describe('the agent route', () => {
  const PORT = 40_517;
  /** `POST /agent-peer/move` through the real guard, with one grant per token. */
  function route(
    t: ReturnType<typeof setup>,
    grants: Record<string, { chat: string; scope: 'caller' | 'child' }>,
  ) {
    const app = new Hono();
    app.route(
      '/agent-peer',
      agentPeerRoutes(
        {
          grants: {
            port: () => PORT,
            isCurrent: () => true,
            lookup: (token: string) =>
              grants[token]
                ? {
                    profileId: t.f.ids.profile,
                    runtimeId: `runtime-${token}`,
                    scope: grants[token].scope,
                    generation: 1,
                    reply: 'reply-key',
                  }
                : null,
          },
          runtimes: {
            get: (id: string) => {
              const token = id.slice('runtime-'.length);
              return grants[token]
                ? ({ profile_id: t.f.ids.profile, active_session_id: grants[token].chat } as never)
                : null;
            },
          },
        },
        agentPeerMoveRoutes({ moves: t.moves }),
      ),
    );
    return async (token: string, body: unknown) => {
      const response = await app.request('/agent-peer/move', {
        method: 'POST',
        headers: {
          host: `127.0.0.1:${PORT}`,
          authorization: `Bearer ${token}`,
          'puddle-peer-helper': '5',
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
  }

  it('schedules from caller scope, refuses child scope, a loose body and another chat', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    const kid = t.child(root);
    const post = route(t, {
      me: { chat: root, scope: 'caller' },
      kid: { chat: kid, scope: 'child' },
    });
    const valid = { request_id: 'first-move', account: String(t.work), note: 'Carry on.' };
    const refused = (status: number, code: string) => ({
      status,
      body: { error: expect.objectContaining({ code }) },
    });
    expect(await post('kid', valid)).toEqual(refused(403, 'not_permitted'));
    expect(await post('me', { ...valid, skip_permissions: true })).toEqual(
      refused(400, 'invalid_request'),
    );
    expect(await post('me', { ...valid, chat: kid })).toEqual(refused(404, 'unknown_chat'));
    expect(t.count('peer_moves')).toBe(0);
    const scheduled = await post('me', valid);
    expect(scheduled.status).toBe(200);
    expect(peerMoveResponseSchema.parse(scheduled.body)).toMatchObject({
      chat_id: root,
      kind: 'hand_over',
      status: 'pending',
    });
  });

  it('refuses a helper request id in the shape of a move’s briefing', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    const post = route(t, { me: { chat: root, scope: 'caller' } });
    const reserved = `move-${randomUUID()}`;
    expect(
      await post('me', { request_id: reserved, account: String(t.work), note: 'Carry on.' }),
    ).toEqual({
      status: 400,
      body: { error: expect.objectContaining({ code: 'invalid_request' }) },
    });
    expect(t.count('peer_moves')).toBe(0);
    // An id that only starts with the word is the helper's own.
    expect(
      (await post('me', { request_id: 'move-parser', account: String(t.work), note: 'Go.' }))
        .status,
    ).toBe(200);
  });
});

describe('counting against the original root', () => {
  /** Six hand overs in a chain from a depth-0 chat, alternating agents, then a seventh. */
  async function chain(limit: number | undefined) {
    const t = setup({ adapter: migratable() });
    t.f.stores.profiles.patchSettings(t.f.ids.profile, {
      peerLimits: limit === undefined ? {} : { maxMovesPerDay: limit },
    });
    const root = await t.chat();
    let current = root;
    for (let i = 0; i < 6; i++) {
      const target = i % 2 === 0 ? t.other : t.f.ids.account;
      const scheduled = t.move(current, { account: String(target) });
      await t.status(current, 'waiting_input');
      const created = t.row(scheduled.scheduled).new_session_id!;
      expect(t.links.position(created)).toEqual({ root_session_id: root, depth: 0 });
      t.f.stores.sessions.setStatus(created, 'running');
      current = created;
    }
    return { t, root, current };
  }

  it('refuses the seventh move in 24 hours when the owner set a move limit of 6', async () => {
    const { t, current } = await chain(6);
    expect(t.refusal(current, { account: String(t.other) })).toBe('budget_exhausted');
  });

  it('accepts it when the limit is unset', async () => {
    const { t, root, current } = await chain(undefined);
    expect(t.move(current, { account: String(t.other) }).status).toBe('pending');
    expect(t.links.startsInLastDay(root, new Date(NOW))).toBe(6);
    expect(t.links.movesInLastDay(root, new Date(NOW))).toBe(6);
  });

  it('counts the hand-over chat’s asks against the original root', async () => {
    const t = setup({ adapter: codexLike });
    const root = await t.chat();
    const kid = t.child(root);
    const scheduled = t.move(root, { take_children: true });
    await t.status(root, 'waiting_input');
    const created = t.row(scheduled.scheduled).new_session_id!;
    expect(t.links.get(kid)!.caller_session_id).toBe(created);
    // One ask the root sent earlier today fills an ask limit of one.
    t.db
      .prepare(
        `INSERT INTO peer_turns (ask_id, profile_id, caller_session_id, root_session_id,
        request_id, intent_digest, target_session_id, created_at, deadline_at, status)
        VALUES (?, ?, ?, ?, 'earlier', ?, ?, ?, ?, 'completed')`,
      )
      .run(
        randomUUID(),
        t.f.ids.profile,
        root,
        root,
        'b'.repeat(64),
        kid,
        new Date(NOW - 60 * 60_000).toISOString(),
        new Date(NOW).toISOString(),
      );
    // The real ask admission, from the hand-over chat to the child it took.
    const asks = new PeerAsks({
      db: t.db,
      sessions: t.f.stores.sessions,
      accounts: t.f.stores.accounts,
      profiles: t.f.stores.profiles,
      links: t.links,
      runtimes: { get: () => null, ownerOf: () => null } as never,
      events: t.f.stores.events,
      adapters: t.f.adapters,
      turns: {
        inspect: () => undefined,
        agentStatus: () => 'waiting_input',
        controlReady: () => true,
      } as never,
      now: () => NOW,
    });
    const caller = { profileId: t.f.ids.profile, sessionId: created };
    const ask = () =>
      asks.ask(caller, kid, { request_id: randomUUID(), prompt: 'How far is the parser?' });
    t.f.stores.profiles.patchSettings(t.f.ids.profile, { peerLimits: { maxAsksPerDay: 1 } });
    expect(ask).toThrow(expect.objectContaining({ code: 'budget_exhausted' }));
    expect(t.count('peer_turns')).toBe(1);
    // The count is the original root's: a limit of two lets one more through.
    t.f.stores.profiles.patchSettings(t.f.ids.profile, { peerLimits: { maxAsksPerDay: 2 } });
    expect(ask().chat_id).toBe(kid);
    expect(t.count('peer_turns')).toBe(2);
    // Its send ends here, with no cancel and no settle, before the fixture closes.
    await asks.close();
  });

  it('counts a continue against the root, and not once it is cancelled', async () => {
    const t = setup({ adapter: migratable() });
    const root = await t.chat();
    const scheduled = t.move(root);
    expect(t.links.movesInLastDay(root, new Date(NOW))).toBe(1);
    expect(t.links.startsInLastDay(root, new Date(NOW))).toBe(1);
    t.moves.cancel(root, scheduled.scheduled);
    expect(t.links.movesInLastDay(root, new Date(NOW))).toBe(0);
  });
});
