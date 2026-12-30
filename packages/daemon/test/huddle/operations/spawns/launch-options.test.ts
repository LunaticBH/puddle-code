import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CONCURRENT_TEMPLATE,
  HUDDLE_RUNTIME_CAPABILITIES,
  huddleComponentSchema,
  runtimeReleaseCapabilities,
  spawnAgentComponent,
  type CreateSessionRequest,
  type HuddleOwnerState,
  type HuddleRevisionActivation,
  type HuddleRuntimeCapabilities,
  type HuddleSpawnOperation,
  type HuddleSpawnRequest,
  type HuddleSpawnScope,
} from '@puddle/shared';
import type { AgentAdapter, LaunchOpts } from '../../../../src/agents/adapter.js';
import { AdapterRegistry } from '../../../../src/agents/registry.js';
import type { Db } from '../../../../src/db/db.js';
import { AccountStore } from '../../../../src/db/stores/accounts.js';
import { huddleRevisionDigest } from '../../../../src/huddle/definitions/revision.js';
import { validateHuddleSpawn } from '../../../../src/huddle/operations/dispatch/authority.js';
import { HuddleExecutionService } from '../../../../src/huddle/execution/service.js';
import { huddleSpawnReceipt } from '../../../../src/huddle/operations/spawns/receipt.js';
import {
  HuddleAgentSpawns,
  huddleSpawnCreateInput,
} from '../../../../src/huddle/operations/spawns/service.js';
import { HuddleSpawnStore } from '../../../../src/huddle/operations/spawns/store.js';
import { resolveHuddleRuntimeRelease } from '../../../../src/runtime/huddle/control/release.js';
import {
  launchHuddleOwner,
  type HuddleLaunchOptions,
} from '../../../../src/runtime/huddle/lifecycle/launch.js';
import { huddleBoundSpawn } from '../../../../src/runtime/huddle/operations/spawns/bindings.js';
import { HuddleRevisionStore } from '../../../../src/runtime/huddle/state/revisions.js';
import type { HuddleOwnerClient } from '../../../../src/runtime/huddle/transport/client.js';
import { requireHuddleHostFeatures } from '../../../../src/runtime/huddle/triggers/definitions.js';
import type { RuntimeLauncher } from '../../../../src/runtime/lifecycle/launcher.js';
import { runtimeBindingIdentity } from '../../../../src/runtime/transport/connections.js';
import { huddleTurnScope } from '../../../helpers/huddle/agent-turns.js';
import { huddleExecutionFixture } from '../../../helpers/huddle/execution.js';
import { spawnGraphSnapshot } from '../../../helpers/huddle/spawn-graph.js';
import { fakeAdapter, fixture } from '../../../helpers/daemon-fixtures.js';
import { peerGrantWorld } from '../../../helpers/peer-grant-world.js';
import { runtimeDatabase } from '../../../helpers/runtime-database.js';
import { runtimeTestAdapter } from '../../../helpers/runtime-test-adapter.js';

/**
 * Model and effort on huddle spawns (peer agents X6, application 28.107). A
 * node declares them with the `model` and `effort` parameter editors. Start
 * and Apply check them against every account the node binds with the checks
 * of a start (`checkLaunchOptions`: the catalogue, the agent's own effort list
 * and the selected release). The owner lets a script ask for them only through
 * a matching binding, the host authority only from an owner with
 * `spawnOptions: 2`, and the host passes them to `SessionService.create`,
 * which stores them with the chat. A graph using them needs `spawnOptions: 2`.
 */

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

/** The test agent with a catalogue: one listed model and two efforts. */
function choosingAdapter(catalogue = true): AgentAdapter {
  return {
    ...runtimeTestAdapter,
    // Skip too, so a graph that only skips passes its own A6 check.
    capabilities: { ...runtimeTestAdapter.capabilities, skipPermissions: true },
    ...(catalogue
      ? {
          launchOptions: {
            models: [{ value: 'sonnet', label: 'Sonnet' }],
            efforts: ['low', 'high'],
          },
        }
      : {}),
  } as AgentAdapter;
}

const spawnOnly = (): never => {
  throw new Error('Spawn-only admission must not attach an existing agent');
};

interface Choice {
  model?: string;
  effort?: string;
  /** Whether the selected release names the agent (peer agents X3). */
  supported?: boolean;
  /** Whether the agent has a catalogue. */
  catalogue?: boolean;
  /** Leave the `account` parameter out of the node. */
  noAccount?: boolean;
  /** Add a true `permissions` parameter and no model or effort. */
  skipOnly?: boolean;
  ownerCapabilities?: Partial<HuddleRuntimeCapabilities>;
  /**
   * Start through the real `launchHuddleOwner`, with the installed release's
   * huddle `spawnOptions` set to this value (absent when undefined). The launch
   * stops with "launch reached" at its last step before durable intent.
   */
  selected?: { spawnOptions?: number };
}

type Parameters = Record<string, unknown>;

/** Adds a parameter to the node's contract and binds it to a literal value. */
function bind(
  graph: ReturnType<typeof spawnGraphSnapshot>,
  name: string,
  parameter: Parameters,
  value: unknown,
) {
  graph.snapshot.components.worker!.parameters[name] =
    parameter as (typeof graph.snapshot.components.worker.parameters)[string];
  graph.snapshot.definition.nodes.find((node) => node.id === 'worker')!.parameters[name] = {
    kind: 'literal',
    value,
  } as never;
}

async function startApplyFixture(choice: Choice = {}) {
  const f = await huddleExecutionFixture();
  closers.push(() => f.close());
  const release = runtimeReleaseCapabilities('1.2.3');
  if (choice.selected) {
    const huddle = { ...release.roles.huddle! };
    delete huddle.spawnOptions;
    if (choice.selected.spawnOptions !== undefined)
      huddle.spawnOptions = choice.selected.spawnOptions;
    release.roles.huddle = huddle;
  }
  writeFileSync(join(f.installed.release, 'RUNTIME_CAPABILITIES.json'), JSON.stringify(release));
  const folder = realpathSync(f.home);
  const accounts = new AccountStore(f.db);
  const adapters = new AdapterRegistry([choosingAdapter(choice.catalogue ?? true)]);
  f.profiles.patchSettings(f.profile.id, { allowSkipPermissions: true });
  const dir = f.paths.accountConfigDir(f.profile.id, runtimeTestAdapter.id, 'Personal');
  mkdirSync(dir, { recursive: true });
  const made = accounts.create({
    profile_id: f.profile.id,
    agent_type: runtimeTestAdapter.id,
    label: 'Personal',
    config_dir: dir,
    skip_permissions_default: true,
  });
  accounts.setLoggedIn(made.id, true);
  const beforeIntent = vi.fn();
  const launchHuddle = vi.fn(async (id: string, options: HuddleLaunchOptions) => {
    if (!choice.selected) {
      options.beforeIntent?.();
      throw new Error('launch reached');
    }
    // The real launch, as RuntimeLauncher.launchHuddle composes it, minus its
    // Windows refusal and service lifetime probe: the selected release is
    // read from the installed RUNTIME_CAPABILITIES.json.
    await launchHuddleOwner(
      { ...f, projects: f.projects, environment: {} },
      id,
      resolveHuddleRuntimeRelease(f.home),
      { kind: 'launchd', bootId: null },
      {
        ...options,
        beforeIntent: () => {
          beforeIntent();
          options.beforeIntent?.();
          throw new Error('launch reached');
        },
      },
      () => false,
    );
  });
  const checkHuddleAvailable = vi.fn(async () => {});
  const launchOptionsSupported = vi.fn((_agent: string) => choice.supported ?? true);
  const ownerState = {
    identity: { runtime_id: randomUUID(), incarnation: randomUUID() },
    control: { generation: 1, activationId: randomUUID() },
    capabilities: { ...HUDDLE_RUNTIME_CAPABILITIES, ...choice.ownerCapabilities },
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
    launcher: { checkHuddleAvailable, launchHuddle, launchOptionsSupported },
  });
  const graph = spawnGraphSnapshot(f.session.huddle_id!, {
    projectId: f.project.id,
    worktree: folder,
    accountId: made.id,
    agent: runtimeTestAdapter.id,
  });
  if (choice.model !== undefined)
    bind(graph, 'model', { schema: { type: 'string' }, editor: 'model' }, choice.model);
  if (choice.effort !== undefined)
    bind(graph, 'effort', { schema: { type: 'string' }, editor: 'effort' }, choice.effort);
  if (choice.skipOnly)
    bind(graph, 'skip', { schema: { type: 'boolean' }, editor: 'permissions' }, true);
  if (choice.noAccount) {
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
  return {
    f,
    account: made,
    start,
    apply,
    refusal,
    refusedEarly,
    launchHuddle,
    ownerApply,
    launchOptionsSupported,
    beforeIntent,
    publish,
  };
}

const reached = (action: 'start' | 'apply') =>
  action === 'start' ? 'launch reached' : 'apply reached';

describe('Start and Apply', () => {
  for (const action of ['start', 'apply'] as const) {
    it(`${action} goes on with a model and effort the agent takes`, async () => {
      const t = await startApplyFixture({ model: 'sonnet', effort: 'high' });
      expect((await t.refusal(t[action]))?.message).toBe(reached(action));
      expect(t.launchOptionsSupported).toHaveBeenCalledWith(runtimeTestAdapter.id);
    });

    it(`${action} retains both as bindings of the activation`, async () => {
      const t = await startApplyFixture({ model: 'opus[1m]', effort: 'low' });
      expect((await t.refusal(t[action]))?.message).toBe(reached(action));
      const bindings =
        action === 'start'
          ? t.launchHuddle.mock.calls[0]![1].bindings
          : (t.ownerApply.mock.calls[0]![1] as { bindings: HuddleRevisionActivation['bindings'] })
              .bindings;
      expect(bindings.worker).toMatchObject({ model: 'opus[1m]', effort: 'low' });
    });

    it(`${action} refuses an effort the agent does not take, before anything is written`, async () => {
      const t = await startApplyFixture({ model: 'sonnet', effort: 'max' });
      const error = await t.refusal(t[action]);
      expect(error).toMatchObject({
        status: 400,
        code: 'effort_unsupported',
        details: { efforts: ['low', 'high'] },
      });
      t.refusedEarly(action);
    });

    it(`${action} refuses a choice the selected release would drop`, async () => {
      const t = await startApplyFixture({ model: 'sonnet', supported: false });
      const error = await t.refusal(t[action]);
      expect(error).toMatchObject({ status: 409, code: 'launch_options_unsupported' });
      t.refusedEarly(action);
    });

    it(`${action} refuses a choice for an agent without a catalogue`, async () => {
      const t = await startApplyFixture({ effort: 'high', catalogue: false });
      const error = await t.refusal(t[action]);
      expect(error).toMatchObject({ status: 400, code: 'launch_options_unsupported' });
      t.refusedEarly(action);
    });

    it(`${action} refuses a node that chooses without binding an account`, async () => {
      const t = await startApplyFixture({ model: 'sonnet', noAccount: true });
      const error = await t.refusal(t[action]);
      expect(error).toMatchObject({
        status: 400,
        code: 'launch_options_unsupported',
        message: 'A model or effort needs an account in the same node',
      });
      t.refusedEarly(action);
    });

    it(`${action} refuses a value that is not a model or an effort`, async () => {
      for (const choice of [{ model: '--yolo' }, { effort: 'huge' }]) {
        const t = await startApplyFixture(choice);
        const error = await t.refusal(t[action]);
        expect(error).toMatchObject({ status: 400, code: 'invalid_launch_options' });
        t.refusedEarly(action);
      }
    });
  }

  it('reads the release again after the storage wait', async () => {
    const t = await startApplyFixture({ model: 'sonnet' });
    t.f.storage.assertAdmission.mockImplementationOnce(async () => {
      t.launchOptionsSupported.mockReturnValue(false);
    });
    const error = await t.refusal(t.start);
    expect(error).toMatchObject({ code: 'launch_options_unsupported' });
    t.refusedEarly('start');
  });

  for (const spawnOptions of [1, undefined])
    it(`Apply refuses a graph using them on an owner with spawnOptions ${spawnOptions ?? 'none'}`, async () => {
      const t = await startApplyFixture({ model: 'sonnet', ownerCapabilities: { spawnOptions } });
      const error = await t.refusal(t.apply);
      expect(error).toMatchObject({ status: 409, code: 'huddle_execution_unsupported' });
      expect(t.ownerApply).not.toHaveBeenCalled();
    });

  it('Apply on an owner with spawnOptions 1 still goes on for a graph that only skips', async () => {
    const t = await startApplyFixture({ skipOnly: true, ownerCapabilities: { spawnOptions: 1 } });
    expect((await t.refusal(t.apply))?.message).toBe('apply reached');
  });

  it('the launch refuses a release with spawnOptions 1 or none for a graph using them', () => {
    const graph = spawnGraphSnapshot('a'.repeat(32), {
      projectId: 'abcdef1234',
      worktree: realpathSync(process.cwd()),
      accountId: 1,
      agent: runtimeTestAdapter.id,
    });
    const skipGraph = spawnGraphSnapshot('b'.repeat(32), {
      projectId: 'abcdef1234',
      worktree: realpathSync(process.cwd()),
      accountId: 1,
      agent: runtimeTestAdapter.id,
    });
    bind(graph, 'effort', { schema: { type: 'string' }, editor: 'effort' }, 'high');
    bind(skipGraph, 'skip', { schema: { type: 'boolean' }, editor: 'permissions' }, true);
    const older = { ...HUDDLE_RUNTIME_CAPABILITIES };
    delete older.spawnOptions;
    for (const capabilities of [older, { ...HUDDLE_RUNTIME_CAPABILITIES, spawnOptions: 1 }])
      expect(() => requireHuddleHostFeatures(graph.snapshot, capabilities)).toThrow(
        'This runtime does not support a model or effort on huddle spawns',
      );
    expect(() =>
      requireHuddleHostFeatures(graph.snapshot, HUDDLE_RUNTIME_CAPABILITIES),
    ).not.toThrow();
    expect(() =>
      requireHuddleHostFeatures(skipGraph.snapshot, {
        ...HUDDLE_RUNTIME_CAPABILITIES,
        spawnOptions: 1,
      }),
    ).not.toThrow();
  });

  for (const spawnOptions of [1, undefined])
    it(`Start through the real launch refuses a selected release with spawnOptions ${spawnOptions ?? 'none'}, before any intent`, async () => {
      const t = await startApplyFixture({ model: 'sonnet', selected: { spawnOptions } });
      const runtimes = join(t.f.home, 'runtimes');
      const before = existsSync(runtimes) ? readdirSync(runtimes).sort() : [];
      const error = await t.refusal(t.start);
      expect(error).toMatchObject({
        status: 409,
        code: 'huddle_execution_unsupported',
        message: 'This runtime does not support a model or effort on huddle spawns',
      });
      expect(t.launchHuddle).toHaveBeenCalledTimes(1);
      expect(t.beforeIntent).not.toHaveBeenCalled();
      expect(t.publish).not.toHaveBeenCalled();
      expect(existsSync(runtimes) ? readdirSync(runtimes).sort() : []).toEqual(before);
    });

  it('Start through the real launch goes on with spawnOptions 1 for a graph that only skips', async () => {
    const t = await startApplyFixture({ skipOnly: true, selected: { spawnOptions: 1 } });
    expect((await t.refusal(t.start))?.message).toBe('launch reached');
    expect(t.beforeIntent).toHaveBeenCalledTimes(1);
  });

  // Review of X6, 2026-12-22: the gate reads the editors a component declares,
  // not the values a node sets. An owner below spawnOptions 2 runs a release
  // whose huddleParameterSchema has no `model` or `effort` editor, so it cannot
  // even restore a revision whose component declares one. The Spawn agent
  // template declares both, so it needs spawnOptions 2 even when both are unset.
  it('the Spawn agent template needs spawnOptions 2 even with model and effort unset', () => {
    const graph = spawnGraphSnapshot('c'.repeat(32), {
      projectId: 'abcdef1234',
      worktree: realpathSync(process.cwd()),
      accountId: 1,
      agent: runtimeTestAdapter.id,
    });
    const snapshot = {
      ...graph.snapshot,
      components: { ...graph.snapshot.components, worker: spawnAgentComponent },
    };
    expect(
      graph.snapshot.definition.nodes.find((node) => node.id === 'worker')!.parameters,
    ).not.toHaveProperty('model');
    const older = { ...HUDDLE_RUNTIME_CAPABILITIES };
    delete older.spawnOptions;
    for (const capabilities of [older, { ...HUDDLE_RUNTIME_CAPABILITIES, spawnOptions: 1 }])
      expect(() => requireHuddleHostFeatures(snapshot, capabilities)).toThrow(
        'This runtime does not support a model or effort on huddle spawns',
      );
    expect(() => requireHuddleHostFeatures(snapshot, HUDDLE_RUNTIME_CAPABILITIES)).not.toThrow();
  });
});

describe('the owner', () => {
  const worktree = realpathSync(process.cwd());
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
        model: { schema: { type: 'string' }, editor: 'model', required: false },
        effort: { schema: { type: 'string' }, editor: 'effort', required: false },
      },
      capabilities: ['sessions'],
      entry: './run.ts',
    });
  const activation = (chosen: { model?: string; effort?: string } = {}) =>
    ({
      bindings: {
        worker: {
          worktree,
          account: '7',
          project: 'abcdef1234',
          provider: 'runtime-test',
          ...chosen,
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
  const base = {
    projectId: 'abcdef1234',
    worktree,
    accountId: 7,
    agent: 'runtime-test',
    mode: 'interactive',
    title: 'Run',
  };

  it('carries a model and effort that match the declared bindings', () => {
    const request = huddleBoundSpawn(
      component(),
      activation({ model: 'sonnet', effort: 'high' }),
      'worker',
      'abcdef1234',
      options({ model: 'sonnet', effort: 'high' }),
    );
    expect(request).toEqual({ ...base, model: 'sonnet', effort: 'high' });
  });

  it('refuses a model or effort the node did not bind', () => {
    for (const [chosen, more, message] of [
      [{}, { model: 'sonnet' }, 'Spawn model must match a declared model binding'],
      [{ model: 'sonnet' }, { model: 'opus' }, 'Spawn model must match a declared model binding'],
      [{}, { effort: 'high' }, 'Spawn effort must match a declared effort binding'],
      [{ effort: 'low' }, { effort: 'high' }, 'Spawn effort must match a declared effort binding'],
    ] as const)
      expect(() =>
        huddleBoundSpawn(component(), activation(chosen), 'worker', 'abcdef1234', options(more)),
      ).toThrow(message);
  });

  it('keeps the request unchanged when the script names neither', () => {
    const request = huddleBoundSpawn(
      component(),
      activation({ model: 'sonnet', effort: 'high' }),
      'worker',
      'abcdef1234',
      options(),
    );
    expect(request).toEqual(base);
  });
});

/** A fixed scope and request, so the intent and receipt below are pinned values. */
const pinnedPath = process.platform === 'win32' ? 'C:\\srv\\work' : '/srv/work';
const pinnedScope = {
  owner: {
    runtime_id: '11111111-1111-4111-8111-111111111111',
    incarnation: '22222222-2222-4222-8222-222222222222',
    launch_id: '33333333-3333-4333-8333-333333333333',
    profile_id: 'abcdef0123',
    project_id: 'abcdef1234',
    session_id: '44444444-4444-4444-8444-444444444444',
    canonical_worktree_path: pinnedPath,
  },
  executionId: '55555555-5555-4555-8555-555555555555',
  invocationId: '66666666-6666-4666-8666-666666666666',
  operationId: '77777777-7777-4777-8777-777777777777',
  activationId: '88888888-8888-4888-8888-888888888888',
  revision: 'a'.repeat(64),
} satisfies HuddleSpawnScope;
const pinnedRequest = {
  projectId: 'abcdef1234',
  worktree: pinnedPath,
  accountId: 3,
  agent: 'runtime-test',
  mode: 'interactive',
  title: 'Morning brief',
} satisfies HuddleSpawnRequest;
const pinnedAgent = {
  runtimeId: '99999999-9999-4999-8999-999999999999',
  incarnation: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  sessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  projectId: 'abcdef1234',
  worktree: pinnedPath,
};

describe('the intent digest', () => {
  const identity = (request: HuddleSpawnRequest) =>
    new HuddleSpawnStore({} as Db).bind(pinnedScope, request, () => true).caller.identity;

  it("keeps today's intent and receipt when the request names neither", () => {
    // Pinned on the code before X6: a spawn without a choice is unchanged.
    expect(identity(pinnedRequest)).toBe(PINNED_INTENT);
    expect(huddleSpawnReceipt(pinnedScope, pinnedRequest, pinnedAgent)).toBe(PINNED_RECEIPT);
  });

  it('gives a request with a model or effort an intent of its own', () => {
    const plain = identity(pinnedRequest);
    const withModel = identity({ ...pinnedRequest, model: 'sonnet' });
    const withEffort = identity({ ...pinnedRequest, effort: 'high' });
    expect(new Set([plain, withModel, withEffort]).size).toBe(3);
  });
});

/** Computed before X6 on each OS, since the pinned path differs between them. */
const PINNED =
  process.platform === 'win32'
    ? {
        intent: 'cc0f1c97fe47ab9885444e846acb8e644bceb23c32fc5d55a05c6b941af7f773',
        receipt: '4fdf9739f788d05da9f83cdead9fc4be1a1ab7d95fa48b39f98a564044cd88fb',
      }
    : {
        intent: '3465db9d6a98eddd229fdb1d477dfcf29d10b471503e1b7344c397e0c7d10cbe',
        receipt: 'eed85f580773b8408734fdb80e862bea1eb287344128e18db4c25d82ddc900fd',
      };
const PINNED_INTENT = PINNED.intent;
const PINNED_RECEIPT = PINNED.receipt;

function spawnFixture() {
  const f = runtimeDatabase('headless');
  closers.push(() => f.db.close());
  f.runtimes.finish(f.binding.runtime_id, 'exited', () =>
    f.sessions.setStatus(f.session.id, 'exited'),
  );
  const { target: _, ...scope } = huddleTurnScope(f);
  const folder = f.launch.identity.canonical_worktree_path;
  const accounts = new AccountStore(f.db);
  const dir = f.paths.accountConfigDir(f.project.profile_id, runtimeTestAdapter.id, 'Personal');
  mkdirSync(dir, { recursive: true });
  const made = accounts.create({
    profile_id: f.project.profile_id,
    agent_type: runtimeTestAdapter.id,
    label: 'Personal',
    config_dir: dir,
    skip_permissions_default: false,
  });
  accounts.setLoggedIn(made.id, true);
  const create = vi.fn(async () => {
    throw new Error('create reached');
  });
  const store = new HuddleSpawnStore(f.db);
  const spawns = new HuddleAgentSpawns({
    store,
    service: { create } as never,
    adapters: new AdapterRegistry([choosingAdapter()]),
    accounts,
    profiles: f.profiles,
    paths: f.paths,
    runtimes: f.runtimes,
    turns: { inspect: () => null } as never,
    connections: { get: () => undefined } as never,
    controls: { stop: async () => {} } as never,
  });
  const request = (more: Partial<HuddleSpawnRequest> = {}): HuddleSpawnRequest => ({
    projectId: f.project.id,
    worktree: folder,
    accountId: made.id,
    agent: runtimeTestAdapter.id,
    mode: 'interactive',
    title: 'Morning brief',
    ...more,
  });
  const spawn = (more: Partial<HuddleSpawnRequest> = {}) =>
    spawns
      .spawn(scope, request(more), new AbortController().signal, () => true)
      .then(
        () => null,
        (error: unknown) => error as Error,
      );
  const mappings = () =>
    (f.db.prepare('SELECT COUNT(*) AS n FROM huddle_runtime_spawns').get() as { n: number }).n;
  /** An agent row as `create` would insert it, with the given pair. */
  const created = (pair: { agent_model?: 'sonnet' | null; agent_effort?: 'high' | null }) => {
    const id = randomUUID();
    f.sessions.create({
      id,
      project_id: f.project.id,
      account_id: made.id,
      worktree_path: folder,
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      kind: 'agent',
      agent_type: runtimeTestAdapter.id,
      title: null,
      skip_permissions: false,
      ...pair,
    });
    return id;
  };
  return { f, scope, folder, account: made, create, store, request, spawn, mappings, created };
}

describe('at spawn time', () => {
  it('passes both to SessionService.create', async () => {
    const t = spawnFixture();
    expect((await t.spawn({ model: 'sonnet', effort: 'high' }))?.message).toBe('create reached');
    expect(t.create).toHaveBeenCalledOnce();
    expect(t.create.mock.calls[0]![0]).toMatchObject({ model: 'sonnet', effort: 'high' });
  });

  it('passes nothing new when the request names neither', async () => {
    const t = spawnFixture();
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

  it('keeps its launch note: it never asks create to omit it (peer agents X37)', async () => {
    const t = spawnFixture();
    expect((await t.spawn())?.message).toBe('create reached');
    expect(t.create.mock.calls[0]![4]).toEqual({ unattended: true });
  });

  it('records the mapping only when the created chat stores the same pair', () => {
    const t = spawnFixture();
    for (const pair of [{}, { agent_model: 'sonnet' as const }, { agent_effort: null }]) {
      const id = t.created(pair);
      const bound = t.store.bind(
        t.scope,
        t.request({ model: 'sonnet', effort: 'high' }),
        () => true,
      );
      expect(() => bound.caller.record(id)).toThrow(
        'Created agent differs from huddle spawn intent',
      );
    }
    // A request without a choice refuses a chat that stores one.
    const chosen = t.created({ agent_model: 'sonnet', agent_effort: 'high' });
    expect(() => t.store.bind(t.scope, t.request(), () => true).caller.record(chosen)).toThrow(
      'Created agent differs from huddle spawn intent',
    );
    expect(t.mappings()).toBe(0);
    t.store
      .bind(t.scope, t.request({ model: 'sonnet', effort: 'high' }), () => true)
      .caller.record(chosen);
    expect(t.mappings()).toBe(1);
  });
});

describe('the host spawn authority', () => {
  function authority(options: { declared: boolean; capabilities?: HuddleRuntimeCapabilities }) {
    const t = spawnFixture();
    const binding = t.f.runtimes.get(t.scope.owner.runtime_id)!;
    const { snapshot } = spawnGraphSnapshot(binding.huddle_id!, t.request());
    if (options.declared) {
      const worker = snapshot.components.worker!;
      snapshot.components.worker = huddleComponentSchema.parse({
        ...worker,
        parameters: {
          ...worker.parameters,
          model: { schema: { type: 'string' }, editor: 'model' },
          effort: { schema: { type: 'string' }, editor: 'effort' },
        },
      });
      Object.assign(snapshot.definition.nodes.find((node) => node.id === 'worker')!.parameters, {
        model: { kind: 'literal', value: 'sonnet' },
        effort: { kind: 'literal', value: 'high' },
      });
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
    return (more: Partial<HuddleSpawnRequest> = {}) =>
      validateHuddleSpawn(t.f.home, binding, client, {
        node: 'worker',
        scope: { ...t.scope, revision: snapshot.digest },
        request: t.request(more),
      } as unknown as HuddleSpawnOperation);
  }
  const refused = 'Huddle spawn differs from its authenticated owner scope';
  const withOptions = (spawnOptions: number | undefined) => {
    const capabilities = { ...HUDDLE_RUNTIME_CAPABILITIES, spawnOptions };
    if (spawnOptions === undefined) delete capabilities.spawnOptions;
    return capabilities;
  };

  it('accepts a model and effort from a spawnOptions 2 owner whose node declares them', () => {
    const validate = authority({ declared: true });
    expect(() => validate({ model: 'sonnet' })).not.toThrow();
    expect(() => validate({ effort: 'high' })).not.toThrow();
  });

  for (const spawnOptions of [1, undefined])
    it(`refuses them from an owner with spawnOptions ${spawnOptions ?? 'none'}`, () => {
      const validate = authority({ declared: true, capabilities: withOptions(spawnOptions) });
      expect(() => validate({ model: 'sonnet' })).toThrow(refused);
      expect(() => validate({ effort: 'high' })).toThrow(refused);
    });

  it('refuses them for a retained node that never declared them', () => {
    const validate = authority({ declared: false });
    expect(() => validate({ model: 'sonnet' })).toThrow(refused);
    expect(() => validate({ effort: 'high' })).toThrow(refused);
  });

  it('keeps accepting a spawn without them, on any owner', () => {
    for (const spawnOptions of [1, undefined])
      expect(() =>
        authority({ declared: false, capabilities: withOptions(spawnOptions) })(),
      ).not.toThrow();
  });
});

describe('the run chat', () => {
  const fixtures: ReturnType<typeof fixture>[] = [];
  afterEach(() => {
    for (const f of fixtures.splice(0)) {
      f.service.beginShutdown();
      f.onboarding.dispose();
    }
  });

  function setup() {
    const calls: Array<{ kind: 'launch' | 'resume'; opts: LaunchOpts }> = [];
    const base = fakeAdapter();
    const adapter: AgentAdapter = {
      ...base,
      launchOptions: { models: [{ value: 'sonnet', label: 'Sonnet' }], efforts: ['low', 'high'] },
      launchArgs: (opts) => {
        calls.push({ kind: 'launch', opts });
        return base.launchArgs(opts);
      },
      resumeArgs: (ref, opts) => {
        calls.push({ kind: 'resume', opts });
        return base.resumeArgs(ref, opts);
      },
    };
    const launch = vi.fn<RuntimeLauncher['launch']>(async () => {});
    const f = fixture({
      adapter,
      runtimeLauncher: { launch, launchOptionsSupported: () => true } as unknown as RuntimeLauncher,
    });
    fixtures.push(f);
    const input = (more: Partial<HuddleSpawnRequest> = {}): CreateSessionRequest =>
      huddleSpawnCreateInput({
        projectId: f.ids.project,
        worktree: realpathSync(f.repoPath),
        accountId: f.ids.account,
        agent: 'fake',
        mode: 'interactive',
        title: 'Morning brief',
        ...more,
      });
    const provider = (call = 0) => launch.mock.calls[call]![2]!.provider!;
    return { f, launch, calls, input, provider };
  }

  it('stores both and passes them on its launch and on every resume', async () => {
    const { f, launch, calls, input, provider } = setup();
    const session = await f.service.create(
      input({ model: 'sonnet', effort: 'high' }),
      'interactive',
      undefined,
      undefined,
      {
        unattended: true,
      },
    );
    expect(f.service.get(session.id)).toMatchObject({
      agent_model: 'sonnet',
      agent_effort: 'high',
    });
    expect(provider()).toMatchObject({ model: 'sonnet', effort: 'high' });
    expect(calls.at(-1)).toMatchObject({
      kind: 'launch',
      opts: { model: 'sonnet', effort: 'high' },
    });
    f.stores.sessions.setAgentSessionRef(session.id, 'exact-ref');
    writeFileSync(join(f.stores.accounts.get(f.ids.account).config_dir, 'conv-exact-ref'), '');
    for (const round of [1, 2]) {
      f.stores.sessions.setStatus(session.id, 'exited');
      await f.service.resume(session.id);
      expect(launch).toHaveBeenCalledTimes(round + 1);
      expect(provider(round)).toMatchObject({
        resume_ref: 'exact-ref',
        model: 'sonnet',
        effort: 'high',
      });
      expect(calls.at(-1)).toMatchObject({
        kind: 'resume',
        opts: { model: 'sonnet', effort: 'high' },
      });
    }
  });

  it("launches with the profile's folder note, byte for byte (peer agents X37)", async () => {
    const { f, calls, input, provider } = setup();
    await f.service.create(input(), 'interactive', undefined, undefined, { unattended: true });
    expect(calls.at(-1)!.opts.prompt).toBe(DEFAULT_CONCURRENT_TEMPLATE);
    expect(provider().prompt).toBe(DEFAULT_CONCURRENT_TEMPLATE);
  });

  it('is refused by create, with no row and no launch, for an effort the agent does not take', async () => {
    const { f, launch, input } = setup();
    const before = f.stores.sessions.list({}).length;
    await expect(f.service.create(input({ effort: 'max' }))).rejects.toMatchObject({
      status: 400,
      code: 'effort_unsupported',
    });
    expect(f.stores.sessions.list({}).length).toBe(before);
    expect(launch).not.toHaveBeenCalled();
  });
});

describe('the peer grant', () => {
  it('a chat a huddle spawned with a model and effort gets none', async () => {
    const w = peerGrantWorld();
    closers.push(() => w.dispose());
    // The ordinary chat of the same profile does get one.
    expect(await w.attach(w.launch(w.root))).not.toBeNull();
    // The world's `launch` starts runtimes: the scope reads the fixture's launch record.
    const { target: _, ...scope } = huddleTurnScope({ ...w, launch: w.record });
    const folder = w.record.identity.canonical_worktree_path;
    const request: HuddleSpawnRequest = {
      projectId: w.project.id,
      worktree: folder,
      accountId: w.account!.id,
      agent: 'runtime-test',
      mode: 'interactive',
      title: 'Morning brief',
      model: 'sonnet',
      effort: 'high',
    };
    const bound = new HuddleSpawnStore(w.db).bind(scope, request, () => true);
    const id = randomUUID();
    w.sessions.create(
      {
        id,
        project_id: w.project.id,
        account_id: w.account!.id,
        worktree_path: folder,
        base_branch: 'main',
        branch: 'main',
        separate_branch: false,
        kind: 'agent',
        agent_type: 'runtime-test',
        agent_mode: 'interactive',
        title: null,
        skip_permissions: false,
        agent_model: 'sonnet',
        agent_effort: 'high',
      },
      undefined,
      bound.caller,
    );
    const runtime = w.launch(id);
    expect(w.runtimes.automatedLaunch(runtime, id)).toBe('huddle_spawn');
    expect(await w.attach(runtime)).toBeNull();
  });
});
