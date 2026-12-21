import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HUDDLE_RUNTIME_CAPABILITIES,
  huddleComponentSchema,
  puddlangStartSchema,
  runtimeReleaseCapabilities,
  type HuddleOwnerState,
  type HuddleRevisionActivation,
  type HuddleRuntimeCapabilities,
  type HuddleSpawnOperation,
} from '@puddle/shared';
import { huddleRevisionDigest } from '../../../../src/huddle/definitions/revision.js';
import { validateHuddleSpawn } from '../../../../src/huddle/operations/dispatch/authority.js';
import type { HuddleOwnerClient } from '../../../../src/runtime/huddle/transport/client.js';
import { runtimeBindingIdentity } from '../../../../src/runtime/transport/connections.js';
import type { AgentAdapter } from '../../../../src/agents/adapter.js';
import { AdapterRegistry } from '../../../../src/agents/registry.js';
import { AccountStore } from '../../../../src/db/stores/accounts.js';
import { HuddleExecutionService } from '../../../../src/huddle/execution/service.js';
import { HuddleSpawnStore } from '../../../../src/huddle/operations/spawns/store.js';
import {
  HuddleAgentSpawns,
  huddleSpawnCreateInput,
} from '../../../../src/huddle/operations/spawns/service.js';
import { PuddlangOperations } from '../../../../src/puddlang/operations.js';
import type { HuddleLaunchOptions } from '../../../../src/runtime/huddle/lifecycle/launch.js';
import { huddleBoundSpawn } from '../../../../src/runtime/huddle/operations/spawns/bindings.js';
import { requireHuddleHostFeatures } from '../../../../src/runtime/huddle/triggers/definitions.js';
import { HuddleRevisionStore } from '../../../../src/runtime/huddle/state/revisions.js';
import { huddleExecutionFixture } from '../../../helpers/huddle/execution.js';
import { spawnGraphSnapshot } from '../../../helpers/huddle/spawn-graph.js';
import { huddleTurnScope } from '../../../helpers/huddle/agent-turns.js';
import { runtimeDatabase } from '../../../helpers/runtime-database.js';
import { runtimeTestAdapter } from '../../../helpers/runtime-test-adapter.js';
import { fakeAdapter, fixture, waitFor } from '../../../helpers/daemon-fixtures.js';

/**
 * Skip permissions on huddle spawns (artifacts and schedules A6, roadmap 3.9
 * and D11). A node declares the choice with the `permissions` parameter
 * editor. Start and Apply evaluate it against the node's account with the
 * rule every launch uses (the adapter, the profile gate and the account's
 * opt-in) and refuse before anything is written. The owner lets a script ask
 * for it only through a true binding, and the host checks it again before
 * the chat is created, which stores it like any other chat.
 */

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

/** Full daemon wiring on a temporary home, with every agent it starts stopped after the test. */
function daemonFixture(adapter: AgentAdapter = fakeAdapter()) {
  const f = fixture({ adapter });
  closers.push(async () => {
    f.service.beginShutdown();
    f.ptys.killAll();
    await waitFor(() => f.ptys.liveCount() === 0);
    f.onboarding.dispose();
    f.logs.closeAll();
  });
  return f;
}

/** The test agent with or without the adapter capability to skip. */
function skippingAdapter(skips: boolean): AgentAdapter {
  return {
    ...runtimeTestAdapter,
    capabilities: { ...runtimeTestAdapter.capabilities, skipPermissions: skips },
  };
}

/** Spawns only, so admission never attaches an existing agent. */
const spawnOnly = (): never => {
  throw new Error('Spawn-only admission must not attach an existing agent');
};

interface Gates {
  adapter?: boolean;
  profile?: boolean;
  account?: boolean;
  /** The node's resolved permissions value. Absent leaves the parameter out. */
  value?: boolean;
  /** Owner capabilities for Apply. */
  ownerCapabilities?: Partial<HuddleRuntimeCapabilities>;
  /** Leave the `account` parameter out of the node, so it binds no account. */
  noAccount?: boolean;
}

async function startApplyFixture(gates: Gates = {}) {
  const f = await huddleExecutionFixture();
  closers.push(() => f.close());
  const metadata = runtimeReleaseCapabilities('1.2.3');
  writeFileSync(join(f.installed.release, 'RUNTIME_CAPABILITIES.json'), JSON.stringify(metadata));
  const folder = realpathSync(f.home);
  const accounts = new AccountStore(f.db);
  const adapters = new AdapterRegistry([skippingAdapter(gates.adapter ?? true)]);
  f.profiles.patchSettings(f.profile.id, { allowSkipPermissions: gates.profile ?? true });
  const dir = f.paths.accountConfigDir(f.profile.id, runtimeTestAdapter.id, 'Personal');
  mkdirSync(dir, { recursive: true });
  const made = accounts.create({
    profile_id: f.profile.id,
    agent_type: runtimeTestAdapter.id,
    label: 'Personal',
    config_dir: dir,
    skip_permissions_default: gates.account ?? true,
  });
  accounts.setLoggedIn(made.id, true);
  // The launch and the owner command are the first writes after every
  // check: reaching them shows the checks passed, and they stop the test.
  const launchHuddle = vi.fn(async (_id: string, options: HuddleLaunchOptions) => {
    options.beforeIntent?.();
    throw new Error('launch reached');
  });
  const checkHuddleAvailable = vi.fn(async () => {});
  const ownerState = {
    identity: { runtime_id: randomUUID(), incarnation: randomUUID() },
    control: { generation: 1, activationId: randomUUID() },
    capabilities: { ...HUDDLE_RUNTIME_CAPABILITIES, ...gates.ownerCapabilities },
  } as unknown as HuddleOwnerState;
  const ownerTarget = {
    runtimeId: ownerState.identity.runtime_id,
    incarnation: ownerState.identity.incarnation,
    generation: ownerState.control.generation,
    activationId: ownerState.control.activationId,
  };
  const inspect = vi.spyOn(f.controls.huddles, 'inspect').mockResolvedValue(ownerState);
  const publish = vi.spyOn(HuddleRevisionStore.prototype, 'publish');
  closers.push(() => publish.mockRestore());
  const ownerApply = vi.spyOn(f.controls.huddles, 'apply').mockImplementation(async () => {
    throw new Error('apply reached');
  });
  const execution = new HuddleExecutionService({
    ...f,
    definitions: f.definitions,
    projects: f.projects,
    storage: f.storage,
    accounts,
    adapters,
    controls: f.controls.huddles,
    agentBinding: spawnOnly,
    launcher: { checkHuddleAvailable, launchHuddle },
  });
  const graph = spawnGraphSnapshot(f.session.huddle_id!, {
    projectId: f.project.id,
    worktree: folder,
    accountId: made.id,
    agent: runtimeTestAdapter.id,
  });
  if (gates.value !== undefined) {
    graph.snapshot.components.worker!.parameters.skip = {
      schema: { type: 'boolean' },
      editor: 'permissions',
      required: true,
    } as (typeof graph.snapshot.components.worker.parameters)[string];
    graph.snapshot.definition.nodes.find((node) => node.id === 'worker')!.parameters.skip = {
      kind: 'literal',
      value: gates.value,
    };
  }
  if (gates.noAccount) {
    delete graph.snapshot.components.worker!.parameters.account;
    delete graph.snapshot.definition.nodes.find((node) => node.id === 'worker')!.parameters.account;
  }
  for (const [name, content] of Object.entries({
    ...graph.snapshot.files,
    'huddle.json': JSON.stringify(graph.snapshot.definition),
    'nodes/example/node.json': JSON.stringify(graph.snapshot.components.worker),
  })) {
    mkdirSync(dirname(join(f.root, name)), { recursive: true });
    writeFileSync(join(f.root, name), content);
  }
  const input = async () => ({ expected_digest: (await f.source()).digest, variables: {} });
  const start = async () => execution.start(f.profile.id, f.session.id, await input(), () => true);
  const apply = async () =>
    execution.apply(
      f.profile.id,
      f.session.id,
      { ...(await input()), target: ownerTarget },
      () => true,
    );
  const refusal = (action: () => Promise<unknown>) =>
    action().then(
      () => null,
      (error: unknown) =>
        error as { status?: number; code?: string; message: string; details?: unknown },
    );
  /** Start never asked the launcher, Apply never asked the owner, nothing was published. */
  const refusedEarly = (action: 'start' | 'apply') => {
    expect(action === 'start' ? checkHuddleAvailable : inspect).not.toHaveBeenCalled();
    expect(launchHuddle).not.toHaveBeenCalled();
    expect(ownerApply).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(existsSync(join(f.home, 'runtimes', ownerTarget.runtimeId))).toBe(false);
  };
  return { f, account: made, start, apply, refusal, refusedEarly, launchHuddle, ownerApply };
}

const reached = (action: 'start' | 'apply') =>
  action === 'start' ? 'launch reached' : 'apply reached';

describe('Start and Apply', () => {
  for (const action of ['start', 'apply'] as const) {
    it(`${action} goes on when the adapter, the profile gate and the account allow it`, async () => {
      const t = await startApplyFixture({ value: true });
      expect((await t.refusal(t[action]))?.message).toBe(reached(action));
    });

    for (const [gate, reason, message] of [
      ['adapter', 'adapter', 'Runtime test cannot skip permission questions'],
      [
        'profile',
        'profile',
        "Skipping permission questions is turned off in this profile's settings",
      ],
      ['account', 'account', 'Personal does not have skip prompts turned on'],
    ] as const) {
      it(`${action} refuses when the ${gate} would refuse`, async () => {
        const t = await startApplyFixture({ value: true, [gate]: false });
        const error = await t.refusal(t[action]);
        expect(error).toMatchObject({
          status: 409,
          code: 'huddle_skip_unavailable',
          message,
          details: { reason, account_id: t.account.id },
        });
        t.refusedEarly(action);
      });
    }

    it(`${action} refuses a node that skips without binding an account`, async () => {
      const t = await startApplyFixture({ value: true, noAccount: true });
      const error = await t.refusal(t[action]);
      expect(error).toMatchObject({
        status: 409,
        code: 'huddle_skip_unavailable',
        message: 'Skipping permission questions needs an account in the same node',
        details: { reason: 'no_account' },
      });
      expect(error?.details).not.toHaveProperty('account_id');
      t.refusedEarly(action);
    });

    it(`${action} keeps today's behaviour when the node leaves skip out or off`, async () => {
      for (const value of [undefined, false]) {
        const t = await startApplyFixture({
          value,
          adapter: false,
          profile: false,
          account: false,
        });
        expect((await t.refusal(t[action]))?.message).toBe(reached(action));
      }
    });
  }

  it('reads the profile gate again after the storage wait', async () => {
    const t = await startApplyFixture({ value: true });
    t.f.storage.assertAdmission.mockImplementationOnce(async () => {
      t.f.profiles.patchSettings(t.f.profile.id, { allowSkipPermissions: false });
    });
    const error = await t.refusal(t.start);
    expect(error).toMatchObject({ code: 'huddle_skip_unavailable' });
    t.refusedEarly('start');
  });

  it('Apply refuses a graph using it on an owner without the capability', async () => {
    const t = await startApplyFixture({
      value: true,
      ownerCapabilities: { spawnOptions: undefined },
    });
    const error = await t.refusal(t.apply);
    expect(error).toMatchObject({ status: 409, code: 'huddle_execution_unsupported' });
    expect(t.ownerApply).not.toHaveBeenCalled();
  });

  it('Apply on such an owner goes on for a graph without it', async () => {
    const t = await startApplyFixture({ ownerCapabilities: { spawnOptions: undefined } });
    expect((await t.refusal(t.apply))?.message).toBe('apply reached');
  });

  it('the launch refuses a release without the capability', async () => {
    const f = await huddleExecutionFixture();
    closers.push(() => f.close());
    const graph = spawnGraphSnapshot(f.session.huddle_id!, {
      projectId: f.project.id,
      worktree: realpathSync(f.home),
      accountId: 1,
      agent: runtimeTestAdapter.id,
    });
    graph.snapshot.components.worker!.parameters.skip = {
      schema: { type: 'boolean' },
      editor: 'permissions',
      required: true,
    } as (typeof graph.snapshot.components.worker.parameters)[string];
    const older = { ...HUDDLE_RUNTIME_CAPABILITIES };
    delete older.spawnOptions;
    expect(() => requireHuddleHostFeatures(graph.snapshot, older)).toThrow(
      'This runtime does not support huddle spawn options',
    );
    expect(() =>
      requireHuddleHostFeatures(graph.snapshot, HUDDLE_RUNTIME_CAPABILITIES),
    ).not.toThrow();
  });
});

describe('the owner', () => {
  const worktree = realpathSync(process.cwd());
  // Parsed in each test, so a refused editor value fails the test, not the file.
  const component = () =>
    huddleComponentSchema.parse({
      format: 1,
      id: 'test.spawn',
      version: 1,
      category: 'script',
      title: 'Spawn',
      inputs: { request: { schema: {} } },
      outputs: {},
      parameters: {
        worktree: { schema: { type: 'string' }, editor: 'worktree' },
        account: { schema: { type: 'string' }, editor: 'account' },
        project: { schema: { type: 'string' }, editor: 'project' },
        provider: { schema: { type: 'string' }, editor: 'agent' },
        skip: { schema: { type: 'boolean' }, editor: 'permissions' },
      },
      capabilities: ['sessions'],
      entry: './run.ts',
    });
  const activation = (skip?: 'true' | 'false') =>
    ({
      bindings: {
        worker: {
          worktree,
          account: '7',
          project: 'abcdef1234',
          provider: 'runtime-test',
          ...(skip ? { skip } : {}),
        },
      },
    }) as unknown as HuddleRevisionActivation;
  const options = (more: Record<string, unknown> = {}) => ({
    agent: 'runtime-test',
    account: '7',
    project: 'abcdef1234',
    worktree,
    title: 'Run',
    ...more,
  });

  it('carries skip only through a true permissions binding', () => {
    const request = huddleBoundSpawn(
      component(),
      activation('true'),
      'worker',
      'abcdef1234',
      options({ skip_permissions: true }),
    );
    expect(request.skipPermissions).toBe(true);
    for (const skip of ['false', undefined] as const)
      expect(() =>
        huddleBoundSpawn(
          component(),
          activation(skip),
          'worker',
          'abcdef1234',
          options({ skip_permissions: true }),
        ),
      ).toThrow('Spawn skip_permissions must match a declared permissions binding');
  });

  it('keeps the request unchanged when the script leaves skip out or off', () => {
    for (const more of [{}, { skip_permissions: false }]) {
      const request = huddleBoundSpawn(
        component(),
        activation('true'),
        'worker',
        'abcdef1234',
        options(more),
      );
      expect(request).toEqual({
        projectId: 'abcdef1234',
        worktree,
        accountId: 7,
        agent: 'runtime-test',
        mode: 'interactive',
        title: 'Run',
      });
    }
  });
});

function spawnFixture(gates: Pick<Gates, 'adapter' | 'profile' | 'account'> = {}) {
  const f = runtimeDatabase('headless');
  closers.push(() => f.db.close());
  f.runtimes.finish(f.binding.runtime_id, 'exited', () =>
    f.sessions.setStatus(f.session.id, 'exited'),
  );
  const { target: _, ...scope } = huddleTurnScope(f);
  const folder = f.launch.identity.canonical_worktree_path;
  const accounts = new AccountStore(f.db);
  f.profiles.patchSettings(f.project.profile_id, {
    allowSkipPermissions: gates.profile ?? true,
  });
  const dir = f.paths.accountConfigDir(f.project.profile_id, runtimeTestAdapter.id, 'Personal');
  mkdirSync(dir, { recursive: true });
  const made = accounts.create({
    profile_id: f.project.profile_id,
    agent_type: runtimeTestAdapter.id,
    label: 'Personal',
    config_dir: dir,
    skip_permissions_default: gates.account ?? true,
  });
  accounts.setLoggedIn(made.id, true);
  const create = vi.fn(async () => {
    throw new Error('create reached');
  });
  const store = new HuddleSpawnStore(f.db);
  const spawns = new HuddleAgentSpawns({
    store,
    service: { create } as never,
    adapters: new AdapterRegistry([skippingAdapter(gates.adapter ?? true)]),
    accounts,
    profiles: f.profiles,
    paths: f.paths,
    runtimes: f.runtimes,
    turns: { inspect: () => null } as never,
    connections: { get: () => undefined } as never,
    controls: { stop: async () => {} } as never,
  });
  const request = (skip?: boolean) => ({
    projectId: f.project.id,
    worktree: folder,
    accountId: made.id,
    agent: runtimeTestAdapter.id,
    mode: 'interactive' as const,
    title: 'Morning brief',
    ...(skip === undefined ? {} : { skipPermissions: skip }),
  });
  const spawn = (skip?: boolean) =>
    spawns
      .spawn(scope, request(skip), new AbortController().signal, () => true)
      .then(
        () => null,
        (error: unknown) => error as Error,
      );
  const sessions = () => f.sessions.list({}).length;
  const mappings = () =>
    (f.db.prepare('SELECT COUNT(*) AS n FROM huddle_runtime_spawns').get() as { n: number }).n;
  return {
    f,
    scope,
    folder,
    account: made,
    create,
    store,
    spawns,
    request,
    spawn,
    sessions,
    mappings,
  };
}

describe('at spawn time', () => {
  it('passes true to SessionService.create', async () => {
    const t = spawnFixture();
    expect((await t.spawn(true))?.message).toBe('create reached');
    expect(t.create).toHaveBeenCalledOnce();
    expect(t.create.mock.calls[0]![0]).toMatchObject({ skip_permissions: true });
  });

  it('passes nothing new when the request leaves skip out', async () => {
    const t = spawnFixture({ adapter: false, profile: false, account: false });
    expect((await t.spawn())?.message).toBe('create reached');
    expect(t.create.mock.calls[0]![0]).toEqual({
      project_id: t.f.project.id,
      account_id: t.account.id,
      join_worktree: t.folder,
      separate_branch: false,
      separate_worktree: false,
      title: 'Morning brief',
    });
  });

  for (const gate of ['adapter', 'profile', 'account'] as const)
    it(`fails the run before create when the ${gate} no longer allows it`, async () => {
      const t = spawnFixture({ [gate]: false });
      const before = t.sessions();
      const error = await t.spawn(true);
      expect(error?.message).toBe(
        'Skipping permission questions is no longer allowed for Personal. ' +
          'Open the huddle and apply it again to review the setting.',
      );
      expect(t.create).not.toHaveBeenCalled();
      expect(t.sessions()).toBe(before);
      expect(t.mappings()).toBe(0);
      // Nothing was admitted or is pending, so the refusal is definite.
      expect(t.spawns.unused(t.scope, t.request(true), () => true)).toBe(true);
    });

  it('does not record a created chat whose skip setting differs from the request', () => {
    const t = spawnFixture();
    const id = randomUUID();
    t.f.sessions.create({
      id,
      project_id: t.f.project.id,
      account_id: t.account.id,
      worktree_path: t.folder,
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      kind: 'agent',
      agent_type: runtimeTestAdapter.id,
      title: null,
      skip_permissions: false,
    });
    const bound = t.store.bind(t.scope, t.request(true), () => true);
    expect(() => bound.caller.record(id)).toThrow('Created agent differs from huddle spawn intent');
    expect(t.mappings()).toBe(0);
  });
});

describe('the host spawn authority', () => {
  /** A retained spawn node, with or without the permissions parameter, and its owner client. */
  function authority(options: { permissions: boolean; capabilities?: HuddleRuntimeCapabilities }) {
    const t = spawnFixture();
    const binding = t.f.runtimes.get(t.scope.owner.runtime_id)!;
    const { snapshot } = spawnGraphSnapshot(binding.huddle_id!, t.request());
    if (options.permissions) {
      const worker = snapshot.components.worker!;
      snapshot.components.worker = huddleComponentSchema.parse({
        ...worker,
        parameters: {
          ...worker.parameters,
          skip: { schema: { type: 'boolean' }, editor: 'permissions' },
        },
      });
      snapshot.definition.nodes.find((node) => node.id === 'worker')!.parameters.skip = {
        kind: 'literal',
        value: true,
      };
      snapshot.files['nodes/example/node.json'] = JSON.stringify(snapshot.components.worker);
      snapshot.files['huddle.json'] = JSON.stringify(snapshot.definition);
      snapshot.digest = huddleRevisionDigest(snapshot.files, snapshot.components);
    }
    new HuddleRevisionStore(t.f.home, binding.runtime_id, binding.huddle_id!).publish(snapshot);
    const client = {
      state: {
        identity: runtimeBindingIdentity(binding),
        capabilities: options.capabilities ?? HUDDLE_RUNTIME_CAPABILITIES,
      },
    } as unknown as HuddleOwnerClient;
    const validate = (skip?: boolean) =>
      validateHuddleSpawn(t.f.home, binding, client, {
        node: 'worker',
        scope: { ...t.scope, revision: snapshot.digest },
        request: t.request(skip),
      } as unknown as HuddleSpawnOperation);
    return validate;
  }

  const older = () => {
    const capabilities = { ...HUDDLE_RUNTIME_CAPABILITIES };
    delete capabilities.spawnOptions;
    return capabilities;
  };
  const refused = 'Huddle spawn differs from its authenticated owner scope';

  it('accepts skip from a capable owner whose retained node declares permissions', () => {
    expect(() => authority({ permissions: true })(true)).not.toThrow();
  });

  it('refuses skip from an owner without spawnOptions', () => {
    expect(() => authority({ permissions: true, capabilities: older() })(true)).toThrow(refused);
  });

  it('refuses skip for a retained node that never declared permissions', () => {
    expect(() => authority({ permissions: false })(true)).toThrow(refused);
  });

  it('keeps accepting a spawn that does not skip, on any owner', () => {
    expect(() => authority({ permissions: false, capabilities: older() })()).not.toThrow();
  });
});

describe('the run chat', () => {
  it('is created with skip on and keeps it on resume', async () => {
    const f = daemonFixture();
    f.stores.profiles.patchSettings(f.ids.profile, { allowSkipPermissions: true });
    f.stores.accounts.setSkipPermissionsDefault(f.ids.account, true);
    const input = huddleSpawnCreateInput({
      projectId: f.ids.project,
      worktree: realpathSync(f.repoPath),
      accountId: f.ids.account,
      agent: 'fake',
      mode: 'interactive',
      title: 'Morning brief',
      skipPermissions: true,
    });
    const session = await f.service.create(input);
    expect(session.skip_permissions).toBe(true);
    await waitFor(() => f.logs.readTail(session.id, 'agent').includes('skip=true'));
    await f.service.kill(session.id);
    const resumed = await f.service.resume(session.id);
    expect(resumed.skip_permissions).toBe(true);
    await waitFor(() => f.logs.readTail(session.id, 'agent').includes('RESUME'));
    expect(f.logs.readTail(session.id, 'agent')).toMatch(/RESUME ref=\S* skip=true/);
    await f.service.kill(session.id);
  });

  it('is refused by create, with no row, when the gate closed after the host check', async () => {
    const f = daemonFixture();
    const before = f.stores.sessions.list({}).length;
    await expect(
      f.service.create(
        huddleSpawnCreateInput({
          projectId: f.ids.project,
          worktree: realpathSync(f.repoPath),
          accountId: f.ids.account,
          agent: 'fake',
          mode: 'interactive',
          title: 'Morning brief',
          skipPermissions: true,
        }),
      ),
    ).rejects.toMatchObject({ status: 400, code: 'skip_permissions_denied' });
    expect(f.stores.sessions.list({}).length).toBe(before);
  });
});

describe('a standalone puddlang programme', () => {
  it('is refused skip_permissions before any session is created', async () => {
    const f = daemonFixture({ ...fakeAdapter(), scriptedTurns: true });
    f.stores.accounts.setLoggedIn(f.ids.account, true);
    f.stores.profiles.patchSettings(f.ids.profile, { allowSkipPermissions: true });
    f.stores.accounts.setSkipPermissionsDefault(f.ids.account, true);
    const operations = new PuddlangOperations(
      { ...f.stores, adapters: f.adapters, service: f.service, worktrees: f.worktrees },
      f.ids.profile,
      puddlangStartSchema.parse({ id: randomUUID(), source: 'export default null', max_agents: 1 }),
      new AbortController().signal,
    );
    const before = f.stores.sessions.list({}).length;
    await expect(
      operations.execute({
        op: 'spawn',
        options: { agent: 'fake', project: f.ids.project, skip_permissions: true },
      }),
    ).rejects.toMatchObject({ status: 400, code: 'skip_permissions_unsupported' });
    expect(f.stores.sessions.list({}).length).toBe(before);
  });
});
