import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import {
  DEFAULT_CONCURRENT_TEMPLATE,
  PEER_ROUTE_ERRORS,
  peerStartRequestSchema,
  sessionPeersResponseSchema,
  type PeerStartRequest,
} from '@puddle/shared';
import type { AgentAdapter, LaunchOpts } from '../../src/agents/adapter.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { codex } from '../../src/agents/codex/index.js';
import { geminiCli } from '../../src/agents/gemini-cli/index.js';
import { opencode } from '../../src/agents/opencode/index.js';
import { PeerLinkStore } from '../../src/db/stores/peer-links.js';
import { PeerRouteError } from '../../src/http/routes/agent-peer/guard.js';
import { sessionRoutes } from '../../src/http/routes/sessions.js';
import { peerCreationCaller } from '../../src/peers/creation-caller.js';
import { PeerStarts } from '../../src/peers/start.js';
import type { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import {
  disposeFixture,
  fakeAdapter,
  fixture,
  fixtureDatabase,
  type Fixture,
} from '../helpers/daemon-fixtures.js';

/**
 * Start (peer agents X12, roadmap 3.3, 3.6, 3.7 and 3.11). A caller starts a
 * child on an account of its own profile through managed creation: no
 * prompt, the caller's own worktree, `unattended`, and the target account's
 * own permission mode. Every owner limit refuses only when the owner set it.
 * The session service is the real one, with a recorded runtime launcher.
 */
const fixtures: Fixture[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) disposeFixture(f);
});

const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const MINUTE = 60_000;

interface SetupOptions {
  adapter?: Partial<AgentAdapter>;
  /**
   * True: the recorded launcher runs the creation caller's `check` and `bind`
   * after the row is written, as the real launcher does, and keeps each
   * refusal in `bindErrors`.
   */
  binds?: boolean;
  /** False: the selected runtime release does not name the agent. */
  releaseNamesAgent?: boolean;
}

function setup(options: SetupOptions = {}) {
  const calls: Array<{ kind: 'launch' | 'resume'; opts: LaunchOpts }> = [];
  const base = fakeAdapter();
  const adapter: AgentAdapter = {
    ...base,
    scriptedTurns: true,
    // The exact channel of each mode, as every adapter with scripted turns has.
    // The recorded launcher never calls them.
    prepareLifecycleLaunch: () => Promise.reject(new Error('Not launched in this test')),
    prepareHeadlessLaunch: () => Promise.reject(new Error('Not launched in this test')),
    launchOptions: { models: [{ value: 'sonnet', label: 'Sonnet' }], efforts: ['low', 'high'] },
    launchArgs: (opts) => {
      calls.push({ kind: 'launch', opts });
      return base.launchArgs(opts);
    },
    resumeArgs: (ref, opts) => {
      calls.push({ kind: 'resume', opts });
      return base.resumeArgs(ref, opts);
    },
    ...options.adapter,
  } as AgentAdapter;
  const bindErrors: unknown[] = [];
  const launch = vi.fn<RuntimeLauncher['launch']>(async (sessionId, _command, launchOptions) => {
    const creation = launchOptions?.creation;
    if (options.binds !== true || creation === undefined) return;
    try {
      creation.check();
      creation.bind({
        runtime_id: randomUUID(),
        incarnation: randomUUID(),
        launch_id: randomUUID(),
        profile_id: f.ids.profile,
        project_id: f.ids.project,
        session_id: sessionId,
        canonical_worktree_path: f.repoPath,
      });
    } catch (error) {
      bindErrors.push(error);
      throw error;
    }
  });
  const f = fixture({
    adapter,
    runtimeLauncher: {
      launch,
      launchOptionsSupported: () => options.releaseNamesAgent !== false,
    } as unknown as RuntimeLauncher,
  });
  fixtures.push(f);
  const db = fixtureDatabase(f);
  const links = new PeerLinkStore(db);
  const { accounts, sessions, profiles, events } = f.stores;
  accounts.setLoggedIn(f.ids.account, true);
  accounts.setPeerSettings(f.ids.account, { peer_access: 'full' });
  profiles.patchSettings(f.ids.profile, { peerControl: true });
  let clock = NOW;
  const create = vi.fn((...args: Parameters<Fixture['service']['create']>) =>
    f.service.create(...args),
  );
  const starts = new PeerStarts({
    sessions,
    accounts,
    profiles,
    links,
    events,
    adapters: f.adapters,
    paths: f.paths,
    service: { create },
    now: () => clock,
  });

  /** An existing chat in the fixture's repository, started by `caller` when given. */
  const chat = (
    more: {
      caller?: string;
      at?: number;
      access?: 'read' | 'write';
      status?: 'starting' | 'running' | 'exited';
      account?: number;
      skip?: boolean;
    } = {},
  ): string => {
    const id = randomUUID();
    const requestId = randomUUID();
    const creation = more.caller
      ? peerCreationCaller(
          links,
          {
            kind: 'child',
            profileId: f.ids.profile,
            callerSessionId: more.caller,
            pattern: 'delegate',
            access: more.access ?? 'read',
            lifetime: 'caller',
            requestId,
            intentDigest: 'a'.repeat(64),
          },
          { now: () => new Date(more.at ?? clock) },
        )
      : undefined;
    sessions.create(
      {
        id,
        project_id: f.ids.project,
        account_id: more.account ?? f.ids.account,
        worktree_path: f.repoPath,
        base_branch: 'main',
        branch: 'main',
        separate_branch: false,
        kind: 'agent',
        agent_type: adapter.id,
        title: more.caller ? null : 'Main chat',
        skip_permissions: more.skip ?? false,
      },
      undefined,
      creation,
    );
    sessions.setStatus(id, more.status ?? 'running');
    return id;
  };
  const root = chat();
  const caller = { profileId: f.ids.profile, sessionId: root };

  const body = (more: Partial<PeerStartRequest> & Record<string, unknown> = {}) =>
    peerStartRequestSchema.parse({ request_id: randomUUID(), account: 'personal', ...more });
  const start = (more: Parameters<typeof body>[0] = {}, from = caller) =>
    starts.start(from, body(more));
  /** The refusal a start gets, or null when it starts. */
  const refusal = async (more: Parameters<typeof body>[0] = {}, from = caller) => {
    try {
      await start(more, from);
      return null;
    } catch (error) {
      if (error instanceof PeerRouteError) return error;
      throw error;
    }
  };
  const count = (table: string) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  return {
    f,
    db,
    adapter,
    links,
    launch,
    bindErrors,
    calls,
    create,
    starts,
    root,
    caller,
    chat,
    body,
    start,
    refusal,
    count,
    setClock: (value: number) => {
      clock = value;
    },
  };
}

describe('the permission mode', () => {
  it('skips only when the target account may and the owner did not forbid it', async () => {
    const t = setup();
    const { accounts, profiles } = t.f.stores;
    // Not allowed by the profile: no skip, even though the caller skips.
    const skipping = t.chat({ skip: true });
    const one = await t.start({}, { ...t.caller, sessionId: skipping });
    expect(t.create.mock.calls[0]![0].skip_permissions).toBeUndefined();
    expect(t.f.service.get(one.chat_id).skip_permissions).toBe(false);
    // Allowed by the profile and opted in by the account: skip.
    profiles.patchSettings(t.f.ids.profile, { allowSkipPermissions: true });
    accounts.setSkipPermissionsDefault(t.f.ids.account, true);
    const two = await t.start();
    expect(t.create.mock.calls[1]![0].skip_permissions).toBe(true);
    expect(t.f.service.get(two.chat_id).skip_permissions).toBe(true);
    // `neverSkip` turns it off again.
    profiles.patchSettings(t.f.ids.profile, { peerLimits: { neverSkip: true } });
    const three = await t.start();
    expect(t.create.mock.calls[2]![0].skip_permissions).toBeUndefined();
    expect(t.f.service.get(three.chat_id).skip_permissions).toBe(false);
  });

  it('never copies the caller’s skip', async () => {
    const t = setup();
    t.f.stores.profiles.patchSettings(t.f.ids.profile, { allowSkipPermissions: true });
    const skipping = t.chat({ skip: true });
    const child = await t.start({}, { ...t.caller, sessionId: skipping });
    expect(t.f.service.get(child.chat_id).skip_permissions).toBe(false);
  });

  it('refuses a body with a permission field', () => {
    for (const extra of [{ skip_permissions: true }, { skip_permissions: false }])
      expect(
        peerStartRequestSchema.safeParse({ request_id: 'r1', account: 'personal', ...extra })
          .success,
      ).toBe(false);
  });
});

describe('the child', () => {
  it('is created unattended, with no prompt, in the caller’s worktree', async () => {
    // An adapter shown askable with no launch prompt (X40), as Codex is.
    const t = setup({ adapter: { promptlessAsk: 'test CLI 1.0, test run' } });
    const child = await t.start({ title: 'Review the parser', access: 'write' });
    const [input, mode, programme, creation, options] = t.create.mock.calls[0]!;
    expect(input).toMatchObject({
      project_id: t.f.ids.project,
      account_id: t.f.ids.account,
      join_worktree: t.f.repoPath,
      separate_branch: false,
      separate_worktree: false,
      title: 'Review the parser',
    });
    expect(input).not.toHaveProperty('prompt');
    expect(mode).toBe('interactive');
    expect(programme).toBeUndefined();
    expect(creation).toBeDefined();
    // No launch prompt: the folder note goes in the child header (X37).
    expect(options).toEqual({ unattended: true, launchNote: 'omit' });
    expect(t.calls[0]).toMatchObject({ kind: 'launch' });
    expect(t.calls[0]!.opts.prompt).toBeUndefined();
    expect(
      (
        t.db.prepare('SELECT unattended FROM sessions WHERE id = ?').get(child.chat_id) as {
          unattended: number;
        }
      ).unattended,
    ).toBe(1);
    expect(t.links.get(child.chat_id)).toMatchObject({
      caller_session_id: t.root,
      root_session_id: t.root,
      depth: 1,
      kind: 'child',
      pattern: 'delegate',
      access: 'write',
      lifetime: 'caller',
    });
    expect(child).toMatchObject({
      title: 'Review the parser',
      account: 'personal',
      account_id: t.f.ids.account,
      provider: t.adapter.id,
      mode: 'interactive',
      access: 'write',
      lifetime: 'caller',
      depth: 1,
    });
  });

  it('records one event on the caller and one on the child, with ids only', async () => {
    const t = setup();
    const child = await t.start();
    const callerEvents = t.f.stores.events.list(t.root).filter((e) => e.type.startsWith('peer_'));
    expect(callerEvents.map((e) => [e.type, e.payload])).toEqual([
      [
        'peer_started',
        {
          chat_id: child.chat_id,
          account_id: t.f.ids.account,
          pattern: 'review',
          access: 'read',
          lifetime: 'caller',
          depth: 1,
        },
      ],
    ]);
    const childEvents = t.f.stores.events
      .list(child.chat_id)
      .filter((e) => e.type.startsWith('peer_'));
    expect(childEvents.map((e) => [e.type, e.payload])).toEqual([
      ['peer_started_by', { caller_id: t.root }],
    ]);
  });

  it('shows its provenance on the session and in its caller’s list for the owner', async () => {
    const t = setup();
    const child = await t.start({ access: 'write', title: 'Fix it' });
    expect(t.f.service.get(child.chat_id).peer).toEqual({
      caller_session_id: t.root,
      root_session_id: t.root,
      depth: 1,
      pattern: 'delegate',
      access: 'write',
      lifetime: 'caller',
      owner_took_over: false,
    });
    expect(t.f.service.get(t.root)).not.toHaveProperty('peer');
    const app = new Hono();
    app.route(
      '/api/sessions',
      sessionRoutes({
        service: t.f.service,
        scanner: t.f.scanner,
        transcripts: { page: async () => ({}) as never },
        peers: { ...t.f.stores, links: t.links, now: () => NOW },
      }),
    );
    const response = await app.request(`/api/sessions/${t.root}/peers`);
    expect(response.status).toBe(200);
    const list = sessionPeersResponseSchema.parse(await response.json());
    expect(list).toEqual({
      chats: [
        expect.objectContaining({
          chat_id: child.chat_id,
          title: 'Fix it',
          account: 'personal',
          access: 'write',
          lifetime: 'caller',
          open_ask: null,
        }),
      ],
      more: false,
    });
    const child2 = await app.request(`/api/sessions/${child.chat_id}/peers`);
    expect(sessionPeersResponseSchema.parse(await child2.json())).toEqual({
      chats: [],
      more: false,
    });
  });

  it('keeps a consult to one answer', async () => {
    const t = setup();
    const child = await t.start({ pattern: 'consult' });
    expect(child.lifetime).toBe('one_shot');
    expect(t.links.get(child.chat_id)).toMatchObject({ pattern: 'consult', lifetime: 'one_shot' });
  });

  it('stores the chosen model and effort and passes them on the launch and every resume', async () => {
    const t = setup();
    const child = await t.start({ model: 'sonnet', effort: 'low' });
    expect(child).toMatchObject({ model: 'sonnet', effort: 'low' });
    expect(t.f.service.get(child.chat_id)).toMatchObject({
      agent_model: 'sonnet',
      agent_effort: 'low',
    });
    expect(t.launch.mock.calls[0]![2]!.provider).toMatchObject({ model: 'sonnet', effort: 'low' });
    t.f.stores.sessions.setAgentSessionRef(child.chat_id, 'exact-ref');
    writeFileSync(join(t.f.stores.accounts.get(t.f.ids.account).config_dir, 'conv-exact-ref'), '');
    for (const round of [1, 2]) {
      t.f.stores.sessions.setStatus(child.chat_id, 'exited');
      await t.f.service.resume(child.chat_id);
      expect(t.launch.mock.calls[round]![2]!.provider).toMatchObject({
        resume_ref: 'exact-ref',
        model: 'sonnet',
        effort: 'low',
      });
      expect(t.calls.at(-1)).toMatchObject({
        kind: 'resume',
        opts: { model: 'sonnet', effort: 'low' },
      });
    }
  });

  it('refuses an effort the agent does not take, and drops it only when asked', async () => {
    const t = setup();
    expect((await t.refusal({ effort: 'max' }))?.code).toBe('effort_unsupported');
    const bare = setup({ adapter: { launchOptions: undefined } });
    expect((await bare.refusal({ effort: 'high' }))?.code).toBe('launch_options_unsupported');
    const dropped = await bare.start({ effort: 'high', effort_optional: true });
    expect(dropped.effort).toBeNull();
    expect(bare.create.mock.calls.at(-1)![0]).not.toHaveProperty('effort');
  });

  it('answers a release that does not name the agent with the one status of its code', async () => {
    const t = setup({ releaseNamesAgent: false });
    const error = await t.refusal({ model: 'sonnet' });
    expect(error?.code).toBe('launch_options_unsupported');
    // Create answers 409 for this case. A peer code has one status, so it is 400 here.
    expect(PEER_ROUTE_ERRORS[error!.code].status).toBe(400);
    expect(t.count('peer_links')).toBe(0);
    expect(t.launch).not.toHaveBeenCalled();
  });
});

describe('no launch note and a peer title (X37)', () => {
  it('keeps the join note for an interactive child unless its adapter was shown askable without one (X40)', async () => {
    // Claude Code, Gemini CLI and OpenCode declare nothing: their interactive
    // children get the concurrency note as launch prompt, as before X37.
    for (const id of ['claude-code', 'gemini-cli', 'opencode']) {
      const t = setup({ adapter: { id } });
      await t.start();
      const [, mode, , , options] = t.create.mock.calls[0]!;
      expect(mode, id).toBe('interactive');
      expect(options, id).toEqual({ unattended: true });
      expect(options, id).not.toHaveProperty('launchNote');
      expect(t.calls[0]!.opts.prompt, id).toBe(DEFAULT_CONCURRENT_TEMPLATE);
    }
    // An adapter that declares `promptlessAsk`, as Codex does, keeps X37's start.
    const codexLike = setup({ adapter: { id: 'codex', promptlessAsk: 'test CLI 1.0, test run' } });
    await codexLike.start();
    expect(codexLike.create.mock.calls[0]![4]).toEqual({ unattended: true, launchNote: 'omit' });
    expect(codexLike.calls[0]!.opts.prompt).toBeUndefined();
  });

  it('starts every headless child with no join note (X40)', async () => {
    const t = setup({ adapter: { id: 'claude-code' } });
    await t.start({ mode: 'headless' });
    const [, mode, , , options] = t.create.mock.calls[0]!;
    expect(mode).toBe('headless');
    expect(options).toEqual({ unattended: true, launchNote: 'omit' });
    expect(t.calls[0]!.opts.prompt).toBeUndefined();
  });

  it('is declared by Codex only, which names the version and run it was shown on (X40)', () => {
    expect(codex.promptlessAsk).toMatch(/0\.177\.4/);
    for (const adapter of [claudeCode, geminiCli, opencode])
      expect(adapter.promptlessAsk, adapter.id).toBeUndefined();
  });

  it('refuses the private option without a creation caller or a joined folder', async () => {
    const t = setup();
    const sessions = t.count('sessions');
    const input = {
      project_id: t.f.ids.project,
      account_id: t.f.ids.account,
      join_worktree: t.f.repoPath,
      separate_branch: false,
      separate_worktree: false,
    };
    await expect(
      t.f.service.create(input, 'interactive', undefined, undefined, { launchNote: 'omit' }),
    ).rejects.toThrow(/launch note/i);
    const creation = peerCreationCaller(t.links, {
      kind: 'child',
      profileId: t.f.ids.profile,
      callerSessionId: t.root,
      pattern: 'delegate',
      access: 'read',
      lifetime: 'caller',
      requestId: 'no-folder',
      intentDigest: 'b'.repeat(64),
    });
    const { join_worktree: _joined, ...unjoined } = input;
    await expect(
      t.f.service.create(unjoined, 'interactive', undefined, creation, { launchNote: 'omit' }),
    ).rejects.toThrow(/launch note/i);
    expect(t.count('sessions')).toBe(sessions);
    expect(t.count('peer_links')).toBe(0);
    expect(t.launch).not.toHaveBeenCalled();
  });

  it('titles a child started with no title as a peer of its caller, for every provider', async () => {
    for (const id of ['claude-code', 'codex', 'gemini-cli', 'opencode']) {
      const t = setup({ adapter: { id } });
      const child = await t.start();
      const title = 'Peer of "Main chat" on personal';
      expect(child.title, id).toBe(title);
      expect(t.create.mock.calls[0]![0].title, id).toBe(title);
      expect(t.f.service.get(child.chat_id).title, id).toBe(title);
      expect(t.f.service.get(child.chat_id).agent_type, id).toBe(id);
    }
  });

  it('cleans the caller title and label, and names an untitled caller plainly', async () => {
    const t = setup();
    t.f.stores.accounts.setLabel(t.f.ids.account, 'my "team"\tone');
    t.f.stores.sessions.setTitle(t.root, 'Fix `it` "now"\u0007 caf\u00e9 ' + 'x'.repeat(300));
    const child = await t.start({ account: String(t.f.ids.account) });
    expect(child.title!.startsWith('Peer of "Fix it now cafe xxx')).toBe(true);
    expect(child.title!.endsWith('" on my team one')).toBe(true);
    expect(child.title!.length).toBeLessThanOrEqual(200);
    const caller = /^Peer of "([^"]*)"/.exec(child.title!)![1]!;
    expect(caller.length).toBe(80);
    // A caller with no title of its own or of its agent.
    t.f.stores.sessions.setTitle(t.root, null);
    const plain = await t.start({ account: String(t.f.ids.account) });
    expect(plain.title).toBe('Peer of "Untitled chat" on my team one');
    // The agent's own title stands in for the caller's, as in the child header.
    t.f.stores.sessions.setAgentSessionRef(t.root, 'root-ref');
    t.f.stores.sessions.setAgentTitle(t.root, 'Agent named it');
    expect(t.f.service.get(t.root).agent_title).toBe('Agent named it');
    const named = await t.start({ account: String(t.f.ids.account) });
    expect(named.title).toBe('Peer of "Agent named it" on my team one');
  });

  it('stores a given title as given', async () => {
    const t = setup();
    const child = await t.start({ title: 'Review "the" parser' });
    expect(child.title).toBe('Review "the" parser');
    expect(t.f.service.get(child.chat_id).title).toBe('Review "the" parser');
  });

  it('keeps the title through a later agent title, and lets an owner rename win', async () => {
    const t = setup();
    const request = t.body();
    const child = await t.starts.start(t.caller, request);
    const app = new Hono();
    app.route(
      '/api/sessions',
      sessionRoutes({
        service: t.f.service,
        scanner: t.f.scanner,
        transcripts: { page: async () => ({}) as never },
        peers: { ...t.f.stores, links: t.links, now: () => NOW },
      }),
    );
    const listed = async () =>
      sessionPeersResponseSchema.parse(
        await (await app.request(`/api/sessions/${t.root}/peers`)).json(),
      ).chats[0]!.title;
    t.f.stores.sessions.setAgentTitle(child.chat_id, 'Shared worktree branch coordination');
    expect((await t.starts.start(t.caller, request)).title).toBe(child.title);
    expect(await listed()).toBe(child.title);
    t.f.service.rename(child.chat_id, 'Parser review');
    expect((await t.starts.start(t.caller, request)).title).toBe('Parser review');
    expect(await listed()).toBe('Parser review');
    // Clearing the rename falls back to the agent's title, as for any chat.
    t.f.service.rename(child.chat_id, '');
    expect(await listed()).toBe('Shared worktree branch coordination');
  });
});

describe('the trust check', () => {
  it('creates nothing when the account has not trusted the folder', async () => {
    const t = setup({
      adapter: {
        folderTrust: {
          read: () => 'not_accepted',
          readWithin: () => 'not_accepted',
          carry: () => 'source_not_accepted',
        },
      },
    });
    const sessions = t.count('sessions');
    const error = await t.refusal();
    expect(error?.code).toBe('folder_trust_required');
    expect(t.count('sessions')).toBe(sessions);
    expect(t.count('peer_links')).toBe(0);
    expect(t.create).not.toHaveBeenCalled();
  });
});

describe('the owner limits', () => {
  it('refuses depth, children, live chats, daily starts and the start rate only when set', async () => {
    const t = setup();
    const { profiles } = t.f.stores;
    const kid = t.chat({ caller: t.root, at: NOW - 2 * 60 * MINUTE });
    const kidCaller = { ...t.caller, sessionId: kid };

    profiles.patchSettings(t.f.ids.profile, { peerLimits: { maxDepth: 1 } });
    expect((await t.refusal({}, kidCaller))?.code).toBe('depth_exceeded');
    profiles.patchSettings(t.f.ids.profile, { peerLimits: { maxDepth: null, maxChildren: 1 } });
    expect((await t.refusal())?.code).toBe('children_exceeded');
    profiles.patchSettings(t.f.ids.profile, { peerLimits: { maxChildren: null, maxLive: 1 } });
    expect((await t.refusal({}, kidCaller))?.code).toBe('profile_peers_exceeded');
    profiles.patchSettings(t.f.ids.profile, { peerLimits: { maxLive: null, maxStartsPerDay: 1 } });
    const daily = await t.refusal({}, kidCaller);
    expect(daily?.code).toBe('budget_exhausted');
    // The oldest start of the day leaves the window in 22 hours.
    expect(daily?.retryAfter).toBe(22 * 60 * 60);
    profiles.patchSettings(t.f.ids.profile, {
      peerLimits: { maxStartsPerDay: null, maxStartsPer10Min: 1 },
    });
    t.chat({ caller: t.root, at: NOW - 4 * MINUTE, status: 'exited' });
    const rate = await t.refusal();
    expect(rate?.code).toBe('start_rate_exceeded');
    expect(rate?.retryAfter).toBe(6 * 60);
    expect(t.create).not.toHaveBeenCalled();
    // The same starts pass once every limit is cleared.
    profiles.patchSettings(t.f.ids.profile, { peerLimits: { maxStartsPer10Min: null } });
    await t.start({}, kidCaller);
  });

  it('with every limit unset starts a fourth child, a child at depth 3 and a 25th start of the day', async () => {
    const t = setup();
    for (let i = 0; i < 3; i += 1) t.chat({ caller: t.root, at: NOW - i * MINUTE });
    expect(t.links.liveChildren(t.root, t.f.ids.profile)).toBe(3);
    const fourth = await t.start();
    expect(t.links.liveChildren(t.root, t.f.ids.profile)).toBe(4);
    const one = t.chat({ caller: t.root });
    const two = t.chat({ caller: one });
    const deep = await t.start({}, { ...t.caller, sessionId: two });
    expect(deep.depth).toBe(3);
    // 17 more ended starts make 24 in the root's day before this one.
    for (let i = 0; i < 17; i += 1)
      t.chat({ caller: t.root, at: NOW - (i + 5) * MINUTE, status: 'exited' });
    expect(t.links.startsInLastDay(t.root, new Date(NOW))).toBe(24);
    const twentyFifth = await t.start();
    expect(t.links.startsInLastDay(t.root, new Date(NOW))).toBe(25);
    expect([fourth, deep, twentyFifth].every((child) => child.chat_id)).toBe(true);
  });

  it('refuses a second write child in one worktree, while a read child still starts', async () => {
    const t = setup();
    await t.start({ access: 'write' });
    const other = t.chat();
    expect((await t.refusal({ access: 'write' }, { ...t.caller, sessionId: other }))?.code).toBe(
      'worktree_writer_busy',
    );
    await t.start({ access: 'read' });
  });

  it('counts the limits again inside the insert, so a start that raced past them is refused', async () => {
    const t = setup();
    const { sessions, profiles } = t.f.stores;
    profiles.patchSettings(t.f.ids.profile, { peerLimits: { maxChildren: 1 } });
    const sessionCount = t.count('sessions');
    // Another start commits its child between the last check before the insert
    // and this start's insert.
    const insert = sessions.create.bind(sessions);
    let competitor: string | null = null;
    vi.spyOn(sessions, 'create').mockImplementation((...args) => {
      if (args[2] !== undefined && competitor === null) {
        competitor = '';
        competitor = t.chat({ caller: t.root });
      }
      return insert(...args);
    });
    expect((await t.refusal())?.code).toBe('children_exceeded');
    expect(competitor).not.toBeNull();
    expect(t.count('peer_links')).toBe(1);
    expect(t.links.liveChildren(t.root, t.f.ids.profile)).toBe(1);
    expect(t.count('sessions')).toBe(sessionCount + 1);
    expect(t.launch).not.toHaveBeenCalled();
  });

  it('does not count the admitted chat against its own limits after its row is written', async () => {
    const cases: Array<{
      name: string;
      limits: Record<string, number>;
      access: 'read' | 'write';
    }> = [
      { name: 'maxChildren', limits: { maxChildren: 1 }, access: 'read' },
      { name: 'maxLive', limits: { maxLive: 1 }, access: 'read' },
      { name: 'maxStartsPerDay', limits: { maxStartsPerDay: 1 }, access: 'read' },
      { name: 'maxStartsPer10Min', limits: { maxStartsPer10Min: 1 }, access: 'read' },
      { name: 'the one writer per folder', limits: {}, access: 'write' },
    ];
    for (const { name, limits, access } of cases) {
      const t = setup({ binds: true });
      t.f.stores.profiles.patchSettings(t.f.ids.profile, { peerLimits: limits });
      const child = await t.start({ access });
      expect(t.launch, name).toHaveBeenCalledTimes(1);
      expect(t.bindErrors, name).toEqual([]);
      expect(t.links.get(child.chat_id), name).toMatchObject({ access });
    }
  });
});

describe('request ids', () => {
  it('returns the first chat for a repeated id, and refuses the id with another body', async () => {
    const t = setup();
    const request = t.body({ title: 'Once' });
    const first = await t.starts.start(t.caller, request);
    const again = await t.starts.start(t.caller, request);
    expect(again.chat_id).toBe(first.chat_id);
    expect(t.create).toHaveBeenCalledTimes(1);
    const conflict = await t.starts
      .start(t.caller, { ...request, title: 'Twice' })
      .catch((error: unknown) => error);
    expect(conflict).toBeInstanceOf(PeerRouteError);
    expect((conflict as PeerRouteError).code).toBe('request_conflict');
    expect(t.create).toHaveBeenCalledTimes(1);
  });

  it('answers a second request with the same id while the first runs with the same chat', async () => {
    const t = setup();
    const request = t.body();
    const [one, two] = await Promise.all([
      t.starts.start(t.caller, request),
      t.starts.start(t.caller, request),
    ]);
    expect(two.chat_id).toBe(one.chat_id);
    expect(t.create).toHaveBeenCalledTimes(1);
  });
});

describe('the account', () => {
  it('refuses an account whose owner did not open it to starts', async () => {
    const t = setup();
    for (const access of ['off', 'call_only'] as const) {
      t.f.stores.accounts.setPeerSettings(t.f.ids.account, { peer_access: access });
      expect((await t.refusal())?.code, access).toBe('account_peer_off');
    }
    t.f.stores.accounts.setPeerSettings(t.f.ids.account, { peer_access: 'start_only' });
    await t.start();
  });

  it('refuses a logged-out account', async () => {
    const t = setup();
    t.f.stores.accounts.setLoggedIn(t.f.ids.account, false);
    expect((await t.refusal())?.code).toBe('account_logged_out');
  });

  it('refuses an account at its limit', async () => {
    const t = setup({
      adapter: {
        readSubscriptionUsage: (() => ({
          reading: { value: [{ used_percentage: 97 }], capturedAt: NOW },
        })) as unknown as AgentAdapter['readSubscriptionUsage'],
      },
    });
    expect((await t.refusal())?.code).toBe('account_limited');
  });

  it('refuses an account whose chats cannot take asks', async () => {
    const t = setup({ adapter: { scriptedTurns: false } });
    expect((await t.refusal())?.code).toBe('peer_not_askable');
  });

  it('refuses a mode with no exact channel and creates nothing (X35)', async () => {
    const interactive = setup({ adapter: { prepareLifecycleLaunch: undefined } });
    const before = interactive.count('sessions');
    expect((await interactive.refusal())?.code).toBe('peer_not_askable');
    expect(interactive.create).not.toHaveBeenCalled();
    expect(interactive.launch).not.toHaveBeenCalled();
    expect(interactive.count('peer_links')).toBe(0);
    expect(interactive.count('sessions')).toBe(before);
    // Its headless channel still starts a headless chat.
    await interactive.start({ mode: 'headless' });

    const headless = setup({ adapter: { prepareHeadlessLaunch: undefined } });
    expect((await headless.refusal({ mode: 'headless' }))?.code).toBe('peer_not_askable');
    expect(headless.create).not.toHaveBeenCalled();
    expect(headless.count('peer_links')).toBe(0);
    await headless.start();
  });

  it('answers another profile’s account by id or label as it answers a missing one', async () => {
    const t = setup();
    const { profiles, accounts } = t.f.stores;
    const second = profiles.create({ name: 'second', branch_prefix: '' });
    const foreign = accounts.create({
      profile_id: second.id,
      agent_type: t.adapter.id,
      label: 'elsewhere',
      config_dir: t.f.paths.accountConfigDir(second.id, t.adapter.id, 'elsewhere'),
      skip_permissions_default: false,
    });
    accounts.setLoggedIn(foreign.id, true);
    accounts.setPeerSettings(foreign.id, { peer_access: 'full' });
    const missing = await t.refusal({ account: 'nobody' });
    const missingId = await t.refusal({ account: '987654' });
    const byId = await t.refusal({ account: String(foreign.id) });
    const byLabel = await t.refusal({ account: 'elsewhere' });
    for (const error of [missing, missingId, byId, byLabel]) {
      expect(error?.code).toBe('account_unavailable');
      expect(error?.retryAfter).toBeUndefined();
    }
    expect(t.create).not.toHaveBeenCalled();
    expect(t.count('peer_links')).toBe(0);
    // Its own account by id starts.
    await t.start({ account: String(t.f.ids.account) });
  });
});
