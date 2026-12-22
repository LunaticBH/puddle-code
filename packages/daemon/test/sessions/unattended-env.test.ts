import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import type { WSContext } from 'hono/ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeCommand } from '@puddle/shared';
import { atomicPrivateJson, secret } from '@puddle/shared/node';
import { deleteEnvNames } from '@puddle/shared/node/platform';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { defaultAdapters } from '../../src/agents/defaults.js';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { openDatabase } from '../../src/db/db.js';
import { DATABASE_SCHEMA_VERSION } from '../../src/db/migrations/index.js';
import { AccountStore } from '../../src/db/stores/accounts.js';
import { SessionStore } from '../../src/db/stores/sessions.js';
import type { RuntimeBinding } from '../../src/db/stores/runtimes.js';
import { ApiError } from '../../src/http/errors.js';
import { sessionRoutes } from '../../src/http/routes/sessions.js';
import { HuddleSpawnStore } from '../../src/huddle/operations/spawns/store.js';
import {
  HuddleAgentSpawns,
  huddleSpawnCreateInput,
} from '../../src/huddle/operations/spawns/service.js';
import { HostAdmission } from '../../src/host/lifecycle/admission.js';
import type { LogStore } from '../../src/logs/log-store.js';
import type { PortScanner } from '../../src/ports/scanner.js';
import type { PtyManager } from '../../src/pty/pty-manager.js';
import type { TerminalTheme } from '../../src/pty/terminal-theme.js';
import { LeaseRegistry } from '../../src/security/leases.js';
import { ownerInputHandler } from '../../src/sessions/owner-input.js';
import { WsGateway } from '../../src/ws/gateway.js';
import type { RuntimeControls } from '../../src/runtime/controller/controls.js';
import type { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import { RuntimeClient } from '../../src/runtime/transport/client.js';
import type { SessionService } from '../../src/sessions/service.js';
import type { TranscriptService } from '../../src/sessions/transcript/service.js';
import { fakeAdapter, fixture, type Fixture } from '../helpers/daemon-fixtures.js';
import { writeHistoricalDatabase } from '../helpers/db/historical.js';
import { huddleTurnScope } from '../helpers/huddle/agent-turns.js';
import { sessionFeedFixture } from '../helpers/huddle/session-feed.js';
import { runtimeDatabase } from '../helpers/runtime-database.js';
import {
  clients,
  fixtureLine,
  launchOwner,
  prepare,
  terminal,
  waitForOwner,
  waitForSnapshot,
} from '../helpers/runtime-fixture.js';
import { placement } from '../helpers/runtime-placement.js';
import { runtimeTestAdapter } from '../helpers/runtime-test-adapter.js';

/**
 * Unattended launch environment (artifacts and schedules A7, roadmap 3.9 and
 * D13). A chat a huddle spawns is marked unattended (`sessions.unattended`,
 * migration 059). While the mark holds, every launch of the chat puts the
 * adapter's `unattendedEnv()` values into the launch command's env, so a
 * scheduled run, an auto-continue relaunch and a boot auto-resume never open
 * a browser page. The owner's first own input to the chat, or his explicit
 * Resume, clears the mark durably before the next launch.
 */

const AUTO_OPEN = { CLAUDE_CODE_ARTIFACT_AUTO_OPEN: '0' };

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

/** The fake agent with Claude's own hook, so the value tested is Claude's. */
function unattendedAdapter(): AgentAdapter {
  return {
    ...fakeAdapter(),
    unattendedEnv: claudeCode.unattendedEnv,
    migrateSession: async () => {},
  };
}

interface Launched {
  env: RuntimeCommand['env'];
  /** The stored mark when the launch passed its last refusal, just before intent. */
  markAtIntent: boolean;
}

/** The daemon fixture with a launcher that records each launch command and stops there. */
function setup() {
  const launched: Launched[] = [];
  const launch = vi.fn<RuntimeLauncher['launch']>(async (sessionId, command, opts = {}) => {
    const { env } = command(undefined as never);
    opts.beforeIntent?.();
    launched.push({ env, markAtIntent: f.stores.sessions.unattended(sessionId) });
  });
  const f: Fixture = fixture({
    adapter: unattendedAdapter(),
    runtimeLauncher: {
      launch,
      accountEnvSupported: () => true,
      launchOptionsSupported: () => true,
      freshRefsSupported: () => true,
    } as unknown as RuntimeLauncher,
  });
  closers.push(() => {
    f.service.beginShutdown();
    f.onboarding.dispose();
  });
  const create = (unattended: boolean) =>
    f.service.create(
      huddleSpawnCreateInput({
        projectId: f.ids.project,
        worktree: realpathSync(f.repoPath),
        accountId: f.ids.account,
        agent: 'fake',
        mode: 'interactive',
        title: 'Morning brief',
      }),
      'interactive',
      undefined,
      undefined,
      unattended ? { unattended: true } : undefined,
    );
  /** As a run chat stands after its owner exited: resumable on its exact conversation. */
  const stopped = (id: string) => {
    f.stores.sessions.setAgentSessionRef(id, 'exact-ref');
    writeFileSync(join(f.stores.accounts.get(f.ids.account).config_dir, 'conv-exact-ref'), '');
    f.stores.sessions.setStatus(id, 'exited');
  };
  return { f, launch, launched, create, stopped };
}

describe('the stored mark', () => {
  it('is off for an ordinary row and on for an unattended one, and follows a native switch', () => {
    const { f } = setup();
    const base = {
      project_id: f.ids.project,
      account_id: f.ids.account,
      worktree_path: f.repoPath,
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      kind: 'agent' as const,
      agent_type: 'fake',
      title: null,
      skip_permissions: false,
    };
    const ordinary = f.stores.sessions.create({ ...base, id: randomUUID() });
    const run = f.stores.sessions.create({ ...base, id: randomUUID(), unattended: true });
    expect(f.stores.sessions.unattended(ordinary.id)).toBe(false);
    expect(f.stores.sessions.unattended(run.id)).toBe(true);
    // Never on the wire.
    expect(f.service.get(run.id)).not.toHaveProperty('unattended');
    // Runtime state follows an exact native switch, the mark with it.
    f.stores.sessions.adoptRuntimeState(run.id, ordinary.id);
    expect(f.stores.sessions.unattended(ordinary.id)).toBe(true);
    expect(f.stores.sessions.clearUnattended(run.id)).toBe(true);
    expect(f.stores.sessions.clearUnattended(run.id)).toBe(false);
    expect(f.stores.sessions.unattended(run.id)).toBe(false);
  });
});

describe('migration 059', () => {
  it('leaves every session from schema 58 attended, with its wire shape unchanged', () => {
    const f = sessionFeedFixture(),
      file = join(f.home, 'old.sqlite');
    closers.push(() => f.cleanup());
    writeHistoricalDatabase(f.db, file, 58);
    const db = openDatabase(file);
    closers.push(() => db.close());
    expect(db.pragma('user_version', { simple: true })).toBe(DATABASE_SCHEMA_VERSION);
    const sessions = new SessionStore(db);
    expect(sessions.unattended(f.session.id)).toBe(false);
    expect(sessions.get(f.session.id)).toEqual(f.sessions.get(f.session.id));
  });
});

describe('a huddle spawn', () => {
  it('creates its chat unattended, and that launch command holds the variable', async () => {
    // The host spawn service, stopped at create: what it asks for.
    const h = runtimeDatabase('headless');
    closers.push(() => h.db.close());
    const { target: _, ...scope } = huddleTurnScope(h);
    const accounts = new AccountStore(h.db);
    const dir = h.paths.accountConfigDir(h.project.profile_id, runtimeTestAdapter.id, 'Personal');
    mkdirSync(dir, { recursive: true });
    const account = accounts.create({
      profile_id: h.project.profile_id,
      agent_type: runtimeTestAdapter.id,
      label: 'Personal',
      config_dir: dir,
      skip_permissions_default: false,
    });
    accounts.setLoggedIn(account.id, true);
    const create = vi.fn(async (..._args: Parameters<SessionService['create']>) => {
      throw new Error('create reached');
    });
    const spawns = new HuddleAgentSpawns({
      store: new HuddleSpawnStore(h.db),
      service: { create } as never,
      adapters: new AdapterRegistry([runtimeTestAdapter]),
      accounts,
      profiles: h.profiles,
      paths: h.paths,
      runtimes: h.runtimes,
      turns: { inspect: () => null } as never,
      connections: { get: () => undefined } as never,
      controls: { stop: async () => {} } as never,
    });
    const request = {
      projectId: h.project.id,
      worktree: h.launch.identity.canonical_worktree_path,
      accountId: account.id,
      agent: runtimeTestAdapter.id,
      mode: 'interactive' as const,
      title: 'Morning brief',
    };
    await expect(
      spawns.spawn(scope, request, new AbortController().signal, () => true),
    ).rejects.toThrow('create reached');
    expect(create).toHaveBeenCalledOnce();
    const [input, mode, programme, , options] = create.mock.calls[0]!;
    expect(options).toEqual({ unattended: true });

    // The same call on the real session service (the caller belongs to the other database).
    const { f, launched } = setup();
    const session = await f.service.create(
      {
        ...input,
        project_id: f.ids.project,
        account_id: f.ids.account,
        join_worktree: realpathSync(f.repoPath),
      },
      mode,
      programme,
      undefined,
      options,
    );
    expect(f.stores.sessions.unattended(session.id)).toBe(true);
    expect(launched).toHaveLength(1);
    expect(launched[0]!.env).toEqual(AUTO_OPEN);
  });
});

describe('a run chat relaunched with nobody present', () => {
  it('carries the variable when auto-continue moves it to another account', async () => {
    const { f, launched, create, stopped } = setup();
    const dir = f.paths.accountConfigDir(f.ids.profile, 'fake', 'other');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'creds.json'), '{}');
    const target = f.stores.accounts.create({
      profile_id: f.ids.profile,
      agent_type: 'fake',
      label: 'other',
      config_dir: dir,
      skip_permissions_default: false,
    });
    const run = await create(true);
    stopped(run.id);
    // Auto-continue's own options (`AutoContinue.move`).
    await f.service.migrate(run.id, target.id, () => true, {
      prompt: 'Continue.',
      refuseInterruption: true,
      keepPermissions: true,
      requireFolderTrust: true,
    });
    expect(f.service.get(run.id).account_id).toBe(target.id);
    expect(launched).toHaveLength(2);
    expect(launched[1]!.env).toEqual(AUTO_OPEN);
    expect(f.stores.sessions.unattended(run.id)).toBe(true);
  });

  it('carries the variable on a boot auto-resume', async () => {
    const { f, launched, create, stopped } = setup();
    const run = await create(true);
    stopped(run.id);
    // What the boot loop in daemon.ts calls for each interrupted session.
    await f.service.resume(run.id);
    expect(launched).toHaveLength(2);
    expect(launched[1]!.env).toEqual(AUTO_OPEN);
    expect(f.stores.sessions.unattended(run.id)).toBe(true);
  });
});

describe('the owner taking over', () => {
  it('an owner Resume launches without it and clears the mark durably before intent', async () => {
    const { f, launched, create, stopped } = setup();
    const run = await create(true);
    stopped(run.id);
    await f.service.resume(run.id, { continuePending: true, byOwner: true });
    expect(launched[1]).toEqual({ env: {}, markAtIntent: false });
    expect(f.stores.sessions.unattended(run.id)).toBe(false);
    // Durable: a later relaunch with nobody present no longer carries it.
    stopped(run.id);
    await f.service.resume(run.id);
    expect(launched[2]!.env).toEqual({});
  });

  it('an owner Resume refused before intent keeps the mark', async () => {
    const { f, launch, launched, create, stopped } = setup();
    const run = await create(true);
    stopped(run.id);
    launch.mockRejectedValueOnce(new ApiError(503, 'runtime_unavailable', 'No service manager.'));
    await expect(
      f.service.resume(run.id, { continuePending: true, byOwner: true }),
    ).rejects.toMatchObject({ code: 'runtime_unavailable' });
    expect(f.stores.sessions.unattended(run.id)).toBe(true);
    expect(launched).toHaveLength(1);
  });

  it('the Resume route is the owner Resume', async () => {
    const resume = vi.fn(async () => ({}) as never);
    const app = new Hono();
    app.route(
      '/api/sessions',
      sessionRoutes({
        service: { resume } as unknown as SessionService,
        scanner: {} as unknown as PortScanner,
        transcripts: {} as unknown as Pick<TranscriptService, 'page'>,
      }),
    );
    const id = randomUUID();
    const response = await app.request(`/api/sessions/${id}/resume`, { method: 'POST' });
    expect(response.status).toBe(200);
    // Peer agents X10: a local lease names its origin.
    expect(resume).toHaveBeenCalledWith(id, {
      continuePending: true,
      byOwner: true,
      origin: 'local',
    });
  });

  it('the first keystroke into the chat clears it, and terminal replies or a shell do not', async () => {
    const { f, launched, create, stopped } = setup();
    const run = await create(true);
    // A focus report and a colour reply are the terminal's own, not typing.
    f.service.observeInput(run.id, '\x1b[I', 'agent');
    f.service.observeInput(run.id, '\x1b]11;rgb:0000/0000/0000\x07', 'agent');
    // Typing into the session's extra shell is not input to the chat.
    f.service.observeInput(run.id, 'ls\r', 'shell-1');
    expect(f.stores.sessions.unattended(run.id)).toBe(true);
    // One keystroke, before Enter: the mark goes at once.
    f.service.observeInput(run.id, 'h', 'agent');
    expect(f.stores.sessions.unattended(run.id)).toBe(false);
    stopped(run.id);
    await f.service.resume(run.id);
    expect(launched[1]!.env).toEqual({});
  });

  it('a prompt answer from the chat clears it', async () => {
    const answerPrompt = vi.fn(async () => {});
    const f = fixture({
      adapter: unattendedAdapter(),
      runtimeControls: { answerPrompt } as unknown as RuntimeControls,
    });
    closers.push(() => {
      f.service.beginShutdown();
      f.onboarding.dispose();
    });
    const run = f.stores.sessions.create({
      id: randomUUID(),
      project_id: f.ids.project,
      account_id: f.ids.account,
      worktree_path: f.repoPath,
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      kind: 'agent',
      agent_type: 'fake',
      title: null,
      skip_permissions: false,
      status: 'waiting_input',
      unattended: true,
    });
    vi.spyOn(f.stores.runtimes, 'ownerOf').mockReturnValue({
      runtime_id: 'runtime',
    } as RuntimeBinding);
    await f.service.answerPrompt(
      run.id,
      { prompt_id: randomUUID(), choice: 'approve' },
      () => true,
    );
    expect(answerPrompt).toHaveBeenCalledOnce();
    expect(f.stores.sessions.unattended(run.id)).toBe(false);
  });

  it('a failed clear never stops a keystroke or a prompt answer (A7 review)', async () => {
    const answerPrompt = vi.fn(async () => {});
    const f = fixture({
      adapter: unattendedAdapter(),
      runtimeControls: { answerPrompt } as unknown as RuntimeControls,
    });
    closers.push(() => {
      f.service.beginShutdown();
      f.onboarding.dispose();
    });
    // Stored as a run chat stands, with no launch: nothing here starts a process.
    const run = f.stores.sessions.create({
      id: randomUUID(),
      project_id: f.ids.project,
      account_id: f.ids.account,
      worktree_path: f.repoPath,
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      kind: 'agent',
      agent_type: 'fake',
      title: null,
      skip_permissions: false,
      status: 'waiting_input',
      unattended: true,
    });
    // A full disk under the database: the write throws.
    const full = Object.assign(new Error('database or disk is full'), { name: 'SqliteError' });
    const clear = vi.spyOn(f.stores.sessions, 'clearUnattended').mockImplementation(() => {
      throw full;
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(() => f.service.observeInput(run.id, 'h', 'agent')).not.toThrow();
      vi.spyOn(f.stores.runtimes, 'ownerOf').mockReturnValue({
        runtime_id: 'runtime',
      } as RuntimeBinding);
      await expect(
        f.service.answerPrompt(run.id, { prompt_id: randomUUID(), choice: 'approve' }, () => true),
      ).resolves.toEqual({ sent: true });
      expect(answerPrompt).toHaveBeenCalledOnce();
      // Only the error's name is logged, never its message or the input.
      expect(warn).toHaveBeenCalledTimes(2);
      for (const [line] of warn.mock.calls) {
        expect(line).toContain('SqliteError');
        expect(line).not.toContain('disk is full');
      }
      // The mark stays, so the next keystroke that can write clears it.
      expect(f.stores.sessions.unattended(run.id)).toBe(true);
      clear.mockRestore();
      f.service.observeInput(run.id, 'i', 'agent');
      expect(f.stores.sessions.unattended(run.id)).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it('a keystroke through the gateway clears it before the terminal receives it (A7 review)', async () => {
    const { f, create } = setup();
    const run = await create(true);
    const activity = { input: vi.fn() };
    const ptys = Object.assign(new EventEmitter(), {
      resize: vi.fn(),
      write: vi.fn(() => {
        // The mark is gone by the time the keystroke is forwarded.
        expect(f.stores.sessions.unattended(run.id)).toBe(false);
      }),
      snapshot: vi.fn(async () => 'screen'),
      size: vi.fn(() => ({ cols: 100, rows: 30 })),
    });
    const gatewayService = Object.assign(new EventEmitter(), {
      get: vi.fn(() => ({})),
      assertLegacyRuntime: vi.fn(),
      expectExit: vi.fn(),
    });
    const authority = new LeaseRegistry();
    const gateway = new WsGateway({
      admission: new HostAdmission(),
      authority,
      ptys: ptys as unknown as PtyManager,
      logs: { readTail: vi.fn(() => '') } as unknown as LogStore,
      service: gatewayService as unknown as SessionService,
      theme: { set: vi.fn() } as unknown as TerminalTheme,
      // The daemon's own wiring, with the real session service behind it.
      ownerInput: ownerInputHandler({ activity, service: f.service }),
    });
    const ws = { readyState: 1, send: vi.fn(), close: vi.fn() } as unknown as WSContext;
    const connection = gateway.connection();
    const receive = (message: object) =>
      connection.onMessage({ data: JSON.stringify(message) }, ws);
    receive({ t: 'auth', token: authority.create().token, resource: secret() });
    receive({ t: 'attach', session: run.id, term: 'agent', cols: 80, rows: 24 });
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.stores.sessions.unattended(run.id)).toBe(true);
    receive({ t: 'stdin', session: run.id, term: 'agent', data: 'h' });
    expect(activity.input).toHaveBeenCalledWith(run.id, 'h');
    expect(ptys.write).toHaveBeenCalledWith(run.id, 'agent', 'h');
    expect(f.stores.sessions.unattended(run.id)).toBe(false);
  });
});

describe('an ordinary chat', () => {
  it('never carries the variable, created or resumed', async () => {
    const { f, launched, create, stopped } = setup();
    const chat = await create(false);
    expect(f.stores.sessions.unattended(chat.id)).toBe(false);
    stopped(chat.id);
    await f.service.resume(chat.id);
    stopped(chat.id);
    await f.service.resume(chat.id, { continuePending: true, byOwner: true });
    expect(launched.map((entry) => entry.env)).toEqual([{}, {}, {}]);
  });
});

describe('the owner process', () => {
  it('gives the spawned agent the variable from the command env the service built', async () => {
    const { launched, create } = setup();
    await create(true);
    const commandEnv = launched[0]!.env;
    const { home, launch, controller, directory } = prepare('interactive');
    launch.main.env = { ...launch.main.env, ...commandEnv };
    atomicPrivateJson(join(directory, 'launch.json'), launch);
    const owner = launchOwner(home, launch.identity.runtime_id, 'provider-owner.mjs');
    await waitForOwner(owner, directory);
    const client = await RuntimeClient.open(home, launch, controller.record);
    clients.push(client);
    const term = terminal(client.state);
    await client.request({
      placement: placement(client),
      t: 'input',
      term: 'agent',
      generation: term.generation,
      source: 'human',
      data: fixtureLine(
        'printf \'auto-open-[%s]\\n\' "$CLAUDE_CODE_ARTIFACT_AUTO_OPEN"\n',
        "console.log('auto-open-[' + process.env.CLAUDE_CODE_ARTIFACT_AUTO_OPEN + ']')",
      ),
    });
    await waitForSnapshot(client, term.generation, 'auto-open-[0]');
  });
});

describe('the hook and unsetEnv', () => {
  const platforms = ['linux', 'darwin', 'win32'] as const;
  /** The hook's names the owner would take out again after every layer. */
  const takenOut = (adapter: AgentAdapter, platform: NodeJS.Platform) => {
    const values = adapter.unattendedEnv?.() ?? {};
    const env: Record<string, string> = { ...values };
    deleteEnvNames(env, adapter.unsetEnv, platform);
    return Object.keys(values).filter((name) => !(name in env));
  };

  it('Claude Code sets the variable that stops a publish opening the browser', () => {
    expect(claudeCode.unattendedEnv?.()).toEqual(AUTO_OPEN);
  });

  it('is disjoint from every shipped adapter’s unsetEnv, prefix entries included', () => {
    const hooked = defaultAdapters.filter((adapter) => adapter.unattendedEnv);
    expect(hooked.map((adapter) => adapter.id)).toContain('claude-code');
    for (const adapter of hooked)
      for (const platform of platforms) expect(takenOut(adapter, platform)).toEqual([]);
  });

  it('the check sees an exact name, a prefix and a Windows spelling', () => {
    const with_ = (unsetEnv: string[]): AgentAdapter => ({ ...claudeCode, unsetEnv });
    expect(takenOut(with_(['CLAUDE_CODE_ARTIFACT_AUTO_OPEN']), 'linux')).toEqual([
      'CLAUDE_CODE_ARTIFACT_AUTO_OPEN',
    ]);
    expect(takenOut(with_(['CLAUDE*']), 'linux')).toEqual(['CLAUDE_CODE_ARTIFACT_AUTO_OPEN']);
    expect(takenOut(with_(['claude_code_*']), 'win32')).toEqual(['CLAUDE_CODE_ARTIFACT_AUTO_OPEN']);
    // POSIX names are exact.
    expect(takenOut(with_(['claude_code_*']), 'linux')).toEqual([]);
  });
});
