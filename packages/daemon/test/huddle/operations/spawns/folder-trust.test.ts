import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  runtimeReleaseCapabilities,
  type Account,
  type HuddleOwnerState,
  type SessionStatus,
} from '@puddle/shared';
import type { AgentAdapter, FolderTrustHooks } from '../../../../src/agents/adapter.js';
import { AdapterRegistry } from '../../../../src/agents/registry.js';
import { AccountStore } from '../../../../src/db/stores/accounts.js';
import type { SessionStore } from '../../../../src/db/stores/sessions.js';
import type { PuddlePaths } from '../../../../src/paths.js';
import { HuddleExecutionService } from '../../../../src/huddle/execution/service.js';
import { HuddleSpawnStore } from '../../../../src/huddle/operations/spawns/store.js';
import { HuddleAgentSpawns } from '../../../../src/huddle/operations/spawns/service.js';
import { ApiError } from '../../../../src/http/errors.js';
import type { HuddleLaunchOptions } from '../../../../src/runtime/huddle/lifecycle/launch.js';
import { HuddleRevisionStore } from '../../../../src/runtime/huddle/state/revisions.js';
import { huddleExecutionFixture } from '../../../helpers/huddle/execution.js';
import { spawnGraphSnapshot } from '../../../helpers/huddle/spawn-graph.js';
import { huddleTurnScope } from '../../../helpers/huddle/agent-turns.js';
import { runtimeDatabase } from '../../../helpers/runtime-database.js';
import { runtimeTestAdapter } from '../../../helpers/runtime-test-adapter.js';

/**
 * Folder trust before huddle spawns (artifacts and schedules A5, roadmap 3.9
 * and D12). Start and Apply, with the owner present, carry an accepted
 * answer into an idle target or refuse. A spawn only reads the account's own
 * answer and never writes, so nothing changes an agent's files while nobody
 * is there. The fake agent keeps its answers as a JSON list of folders in its
 * Puddle-made config folder.
 */

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

function trustFile(account: Pick<Account, 'config_dir'>): string {
  return join(account.config_dir, 'trust.json');
}

function accepted(account: Pick<Account, 'config_dir'>): string[] {
  const file = trustFile(account);
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as string[]) : [];
}

interface AdapterShape {
  /** The hooks' `asksHeadless`, as Claude Code's adapter sets it to false. */
  asksHeadless?: boolean;
  /** Leaves out the optional capped read. */
  withoutReadWithin?: boolean;
}

/** The fake agent with folder trust hooks, as Claude Code's adapter offers them. */
function trustingAdapter(shape: AdapterShape = {}) {
  const read = vi.fn<FolderTrustHooks['read']>((account, folder) =>
    accepted(account).includes(folder) ? 'accepted' : 'not_accepted',
  );
  const readWithin = vi.fn<NonNullable<FolderTrustHooks['readWithin']>>((account, folder) =>
    accepted(account).includes(folder) ? 'accepted' : 'not_accepted',
  );
  const carry = vi.fn<FolderTrustHooks['carry']>((source, target, folder) => {
    if (!accepted(source).includes(folder)) return 'source_not_accepted';
    if (accepted(target).includes(folder)) return 'already';
    writeFileSync(trustFile(target), JSON.stringify([...accepted(target), folder]));
    return 'carried';
  });
  const adapter = {
    ...runtimeTestAdapter,
    folderTrust: {
      read,
      ...(shape.withoutReadWithin ? {} : { readWithin }),
      carry,
      ...(shape.asksHeadless === undefined ? {} : { asksHeadless: shape.asksHeadless }),
    },
  } as AgentAdapter;
  return { adapter, read, readWithin, carry };
}

/** Accounts of the fake agent in Puddle-made config folders, with activity and trust. */
function accountMaker(
  f: {
    paths: PuddlePaths;
    sessions: SessionStore;
    project: { id: string; profile_id: string };
  },
  accounts: AccountStore,
  folder: string,
) {
  const row = (accountId: number, status: SessionStatus, activeAt?: string) => {
    const id = randomUUID();
    f.sessions.create({
      id,
      project_id: f.project.id,
      account_id: accountId,
      worktree_path: folder,
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      kind: 'agent',
      agent_type: runtimeTestAdapter.id,
      title: null,
      skip_permissions: false,
      status,
    });
    if (activeAt) f.sessions.touchActivity(id, activeAt);
  };
  const make = (label: string, more: { trusts?: boolean; activeAt?: string } = {}) => {
    const dir = f.paths.accountConfigDir(f.project.profile_id, runtimeTestAdapter.id, label);
    mkdirSync(dir, { recursive: true });
    const made = accounts.create({
      profile_id: f.project.profile_id,
      agent_type: runtimeTestAdapter.id,
      label,
      config_dir: dir,
      skip_permissions_default: false,
    });
    accounts.setLoggedIn(made.id, true);
    if (more.trusts) writeFileSync(trustFile(made), JSON.stringify([folder]));
    if (more.activeAt) row(made.id, 'exited', more.activeAt);
    return accounts.get(made.id);
  };
  return { make, row };
}

/** The graph only spawns, so admission never attaches an existing agent. */
const spawnOnly = (): never => {
  throw new Error('Spawn-only admission must not attach an existing agent');
};

async function startApplyFixture(more: AdapterShape & { mode?: 'interactive' | 'headless' } = {}) {
  const f = await huddleExecutionFixture();
  closers.push(() => f.close());
  const metadata = runtimeReleaseCapabilities('1.2.3');
  metadata.roles.huddle = { ...metadata.roles.huddle!, spawns: 1 };
  writeFileSync(join(f.installed.release, 'RUNTIME_CAPABILITIES.json'), JSON.stringify(metadata));
  const folder = realpathSync(f.home);
  const accounts = new AccountStore(f.db);
  const trust = trustingAdapter(more);
  const adapters = new AdapterRegistry([trust.adapter]);
  const { make, row } = accountMaker(f, accounts, folder);
  const target = make('Personal');
  // The launch and the owner command are the first writes after the carry:
  // reaching them shows every check passed, and they stop the test there.
  // The stub launcher runs the caller's pre-intent step, as the real one does
  // after its own refusals (A5 review).
  const launchHuddle = vi.fn(async (_id: string, options: HuddleLaunchOptions) => {
    options.beforeIntent?.();
    throw new Error('launch reached');
  });
  const checkHuddleAvailable = vi.fn(async () => {});
  const ownerState = {
    identity: { runtime_id: randomUUID(), incarnation: randomUUID() },
    control: { generation: 1, activationId: randomUUID() },
    capabilities: { ...metadata.roles.huddle, operations: 2, spawns: 1 },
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
    folderTrust: { paths: f.paths, accounts, sessions: f.sessions, runtimes: f.runtimes },
  });
  const graph = spawnGraphSnapshot(f.session.huddle_id!, {
    projectId: f.project.id,
    worktree: folder,
    accountId: target.id,
    agent: runtimeTestAdapter.id,
  });
  if (more.mode) {
    // The Spawn agent template's mode parameter (28.8), resolved from the node.
    graph.snapshot.components.worker!.parameters.mode = {
      schema: { type: 'string', enum: ['interactive', 'headless'] },
      default: 'interactive',
    } as (typeof graph.snapshot.components.worker.parameters)[string];
    graph.snapshot.definition.nodes.find((node) => node.id === 'worker')!.parameters.mode = {
      kind: 'literal',
      value: more.mode,
    };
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
  /**
   * The refusal came from the read-only check in the shared source path:
   * Start never asked the launcher and Apply never asked the owner, and no
   * revision was published under the owner's runtime.
   */
  const refusedEarly = (action: 'start' | 'apply') => {
    expect(action === 'start' ? checkHuddleAvailable : inspect).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    // `runtimeDirectory` would create it, so the path is joined here.
    expect(existsSync(join(f.home, 'runtimes', ownerTarget.runtimeId))).toBe(false);
  };
  const refusal = (action: () => Promise<unknown>) =>
    action().then(
      () => null,
      (error: unknown) => error as { status?: number; code?: string; message: string },
    );
  return {
    f,
    folder,
    accounts,
    trust,
    target,
    make,
    row,
    launchHuddle,
    checkHuddleAvailable,
    inspect,
    publish,
    ownerTarget,
    ownerApply,
    refusedEarly,
    start,
    apply,
    refusal,
  };
}

describe('Start and Apply', () => {
  for (const action of ['start', 'apply'] as const) {
    it(`${action} carries from the most recently active accepted account`, async () => {
      const t = await startApplyFixture();
      const older = t.make('Older', { trusts: true, activeAt: '2026-12-01T08:00:00.000Z' });
      const recent = t.make('Work', { trusts: true, activeAt: '2026-12-10T08:00:00.000Z' });
      const error = await t.refusal(t[action]);
      expect(error?.message).toBe(action === 'start' ? 'launch reached' : 'apply reached');
      expect(t.trust.carry).toHaveBeenCalledTimes(1);
      const [source, target, folder] = t.trust.carry.mock.calls[0]!;
      expect(source.config_dir).toBe(recent.config_dir);
      expect(source.config_dir).not.toBe(older.config_dir);
      expect(target.config_dir).toBe(t.target.config_dir);
      expect(folder).toBe(t.folder);
      expect(accepted(t.target)).toEqual([t.folder]);
      const carried = t.trust.carry.mock.invocationCallOrder[0]!;
      if (action === 'start')
        // Start's carry is the launcher's pre-intent step, after its admission.
        expect(carried).toBeGreaterThan(t.launchHuddle.mock.invocationCallOrder[0]!);
      // Apply's carry comes before it publishes the revision.
      else expect(carried).toBeLessThan(t.publish.mock.invocationCallOrder[0]!);
    });

    it(`${action} goes on without a carry when the target already accepted`, async () => {
      const t = await startApplyFixture();
      writeFileSync(trustFile(t.target), JSON.stringify([t.folder]));
      t.make('Work', { trusts: true, activeAt: '2026-12-10T08:00:00.000Z' });
      const error = await t.refusal(t[action]);
      expect(error?.message).toBe(action === 'start' ? 'launch reached' : 'apply reached');
      expect(t.trust.carry).not.toHaveBeenCalled();
    });

    it(`${action} refuses with the message when no account accepted`, async () => {
      const t = await startApplyFixture();
      t.make('Work', { activeAt: '2026-12-10T08:00:00.000Z' });
      const error = await t.refusal(t[action]);
      expect(error).toMatchObject({
        status: 409,
        code: 'huddle_folder_trust_required',
        message: 'Open a chat in this project on Personal once and answer the trust question.',
        details: { reason: 'no_source', account_id: t.target.id },
      });
      expect(t.trust.carry).not.toHaveBeenCalled();
      expect(t.launchHuddle).not.toHaveBeenCalled();
      expect(t.ownerApply).not.toHaveBeenCalled();
      t.refusedEarly(action);
    });

    it(`${action} refuses with 409 when the target may be busy`, async () => {
      const t = await startApplyFixture();
      t.make('Work', { trusts: true, activeAt: '2026-12-10T08:00:00.000Z' });
      t.row(t.target.id, 'running');
      const error = await t.refusal(t[action]);
      expect(error).toMatchObject({
        status: 409,
        code: 'huddle_folder_trust_required',
        message:
          'Puddle cannot record folder trust for Personal while it is in use. ' +
          'Answer the trust question in a chat on Personal, or try again when it is idle.',
        details: { reason: 'busy', account_id: t.target.id },
      });
      expect(t.trust.carry).not.toHaveBeenCalled();
      expect(accepted(t.target)).toEqual([]);
      expect(t.launchHuddle).not.toHaveBeenCalled();
      expect(t.ownerApply).not.toHaveBeenCalled();
      t.refusedEarly(action);
    });

    it(`${action} neither carries nor refuses for a headless spawn the agent does not ask in`, async () => {
      const t = await startApplyFixture({ mode: 'headless', asksHeadless: false });
      // No account accepted the folder, which would refuse an interactive spawn.
      t.make('Work', { activeAt: '2026-12-10T08:00:00.000Z' });
      const error = await t.refusal(t[action]);
      expect(error?.message).toBe(action === 'start' ? 'launch reached' : 'apply reached');
      expect(t.trust.carry).not.toHaveBeenCalled();
      expect(t.trust.readWithin).not.toHaveBeenCalled();
      expect(accepted(t.target)).toEqual([]);
    });

    it(`${action} still checks a headless spawn when the agent asks there too`, async () => {
      const t = await startApplyFixture({ mode: 'headless' });
      t.make('Work', { activeAt: '2026-12-10T08:00:00.000Z' });
      const error = await t.refusal(t[action]);
      expect(error).toMatchObject({
        code: 'huddle_folder_trust_required',
        details: { reason: 'no_source' },
      });
    });

    it(`${action} still checks an interactive spawn of an agent that skips headless`, async () => {
      const t = await startApplyFixture({ mode: 'interactive', asksHeadless: false });
      t.make('Work', { activeAt: '2026-12-10T08:00:00.000Z' });
      const error = await t.refusal(t[action]);
      expect(error).toMatchObject({
        code: 'huddle_folder_trust_required',
        details: { reason: 'no_source' },
      });
    });

    it(`${action} refuses an agent whose answer cannot be read within the cap`, async () => {
      // A spawn reads only within the cap, so it would fail every run.
      const t = await startApplyFixture({ withoutReadWithin: true });
      writeFileSync(trustFile(t.target), JSON.stringify([t.folder]));
      const error = await t.refusal(t[action]);
      expect(error).toMatchObject({ status: 409, code: 'huddle_execution_unsupported' });
      expect(t.trust.carry).not.toHaveBeenCalled();
      expect(t.launchHuddle).not.toHaveBeenCalled();
      expect(t.ownerApply).not.toHaveBeenCalled();
      t.refusedEarly(action);
    });
  }

  it('does not carry when the launcher refuses before its intent', async () => {
    const t = await startApplyFixture();
    t.make('Work', { trusts: true, activeAt: '2026-12-10T08:00:00.000Z' });
    t.launchHuddle.mockImplementationOnce(async () => {
      throw ApiError.conflict('runtime_busy', 'Too many pending runtime launches');
    });
    const error = await t.refusal(t.start);
    expect(error).toMatchObject({ code: 'runtime_busy' });
    expect(t.launchHuddle).toHaveBeenCalledOnce();
    expect(t.trust.carry).not.toHaveBeenCalled();
    expect(accepted(t.target)).toEqual([]);
  });

  it('reads the trust again after the waits before it carries', async () => {
    const t = await startApplyFixture();
    t.make('Work', { trusts: true, activeAt: '2026-12-10T08:00:00.000Z' });
    // The target turns busy while Start waits on the runtime check.
    const check = vi.fn(async () => {
      t.row(t.target.id, 'running');
    });
    const service = new HuddleExecutionService({
      ...t.f,
      accounts: t.accounts,
      adapters: new AdapterRegistry([t.trust.adapter]),
      controls: t.f.controls.huddles,
      agentBinding: spawnOnly,
      launcher: { checkHuddleAvailable: check, launchHuddle: t.launchHuddle },
      folderTrust: {
        paths: t.f.paths,
        accounts: t.accounts,
        sessions: t.f.sessions,
        runtimes: t.f.runtimes,
      },
    });
    const digest = (await t.f.source()).digest;
    const error = await t.refusal(() =>
      service.start(
        t.f.profile.id,
        t.f.session.id,
        { expected_digest: digest, variables: {} },
        () => true,
      ),
    );
    expect(check).toHaveBeenCalledOnce();
    expect(error).toMatchObject({
      status: 409,
      code: 'huddle_folder_trust_required',
      details: { reason: 'busy' },
    });
    expect(t.trust.carry).not.toHaveBeenCalled();
    // The carry runs inside the launcher's admission, just before its intent,
    // and refused there: the stub never reached its launch.
    expect(t.launchHuddle).toHaveBeenCalledOnce();
    expect(accepted(t.target)).toEqual([]);
  });
});

function spawnFixture(shape: AdapterShape = {}, mode: 'interactive' | 'headless' = 'interactive') {
  const f = runtimeDatabase('headless');
  closers.push(() => f.db.close());
  f.runtimes.finish(f.binding.runtime_id, 'exited', () =>
    f.sessions.setStatus(f.session.id, 'exited'),
  );
  const { target: _, ...scope } = huddleTurnScope(f);
  const folder = f.launch.identity.canonical_worktree_path;
  const accounts = new AccountStore(f.db);
  const trust = trustingAdapter(shape);
  const { make } = accountMaker(f, accounts, folder);
  const target = make('Personal');
  const create = vi.fn(async () => {
    throw new Error('create reached');
  });
  const spawns = new HuddleAgentSpawns({
    store: new HuddleSpawnStore(f.db),
    service: { create } as never,
    adapters: new AdapterRegistry([trust.adapter]),
    accounts,
    paths: f.paths,
    runtimes: f.runtimes,
    turns: { inspect: () => null } as never,
    connections: { get: () => undefined } as never,
    controls: { stop: async () => {} } as never,
  });
  const request = {
    projectId: f.project.id,
    worktree: folder,
    accountId: target.id,
    agent: runtimeTestAdapter.id,
    mode,
    title: 'Morning brief',
  };
  const spawn = () =>
    spawns
      .spawn(scope, request, new AbortController().signal, () => true)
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
    trust,
    target,
    make,
    create,
    spawns,
    request,
    spawn,
    sessions,
    mappings,
  };
}

describe('at spawn time', () => {
  it('creates the chat when the account accepted the folder', async () => {
    const t = spawnFixture();
    writeFileSync(trustFile(t.target), JSON.stringify([t.folder]));
    const error = await t.spawn();
    expect(error?.message).toBe('create reached');
    expect(t.create).toHaveBeenCalledOnce();
    expect(t.trust.carry).not.toHaveBeenCalled();
  });

  it('fails the run with no session row when the account did not accept the folder', async () => {
    const t = spawnFixture();
    // An accepted source is present, and still nothing is carried.
    t.make('Work', { trusts: true, activeAt: '2026-12-10T08:00:00.000Z' });
    const before = t.sessions();
    const error = await t.spawn();
    expect(error?.message).toBe(
      'Folder trust for Personal is missing. Open the schedule and press Resume to record it.',
    );
    expect(t.create).not.toHaveBeenCalled();
    expect(t.trust.carry).not.toHaveBeenCalled();
    expect(accepted(t.target)).toEqual([]);
    expect(t.sessions()).toBe(before);
    expect(t.mappings()).toBe(0);
    // Nothing was admitted or is pending, so the refusal is definite.
    expect(t.spawns.unused(t.scope, t.request, () => true)).toBe(true);
  });

  it('fails the run when the account folder was not made by Puddle', async () => {
    const t = spawnFixture();
    const foreign = join(t.f.home, 'elsewhere');
    mkdirSync(foreign, { recursive: true });
    writeFileSync(join(foreign, 'trust.json'), JSON.stringify([t.folder]));
    t.f.db.prepare('UPDATE accounts SET config_dir = ? WHERE id = ?').run(foreign, t.target.id);
    const error = await t.spawn();
    expect(error?.message).toBe(
      'Folder trust for Personal is missing. Open the schedule and press Resume to record it.',
    );
    expect(t.create).not.toHaveBeenCalled();
    expect(t.trust.readWithin).not.toHaveBeenCalled();
  });

  it('reads the answer within the cap and never with the uncapped read', async () => {
    const t = spawnFixture();
    writeFileSync(trustFile(t.target), JSON.stringify([t.folder]));
    await t.spawn();
    expect(t.trust.readWithin).toHaveBeenCalled();
    expect(t.trust.read).not.toHaveBeenCalled();
  });

  it('creates a headless chat on an untrusted account when the agent does not ask there', async () => {
    const t = spawnFixture({ asksHeadless: false }, 'headless');
    const error = await t.spawn();
    expect(error?.message).toBe('create reached');
    expect(t.create).toHaveBeenCalledOnce();
    expect(t.trust.readWithin).not.toHaveBeenCalled();
    expect(t.trust.carry).not.toHaveBeenCalled();
  });

  it('fails a headless spawn when the agent asks there too', async () => {
    const t = spawnFixture({}, 'headless');
    const error = await t.spawn();
    expect(error?.message).toBe(
      'Folder trust for Personal is missing. Open the schedule and press Resume to record it.',
    );
    expect(t.create).not.toHaveBeenCalled();
  });

  it('fails an interactive spawn of an agent that skips the question headless', async () => {
    const t = spawnFixture({ asksHeadless: false });
    const error = await t.spawn();
    expect(error?.message).toBe(
      'Folder trust for Personal is missing. Open the schedule and press Resume to record it.',
    );
    expect(t.create).not.toHaveBeenCalled();
  });

  it('creates as before for an agent with no folder trust question', async () => {
    const t = spawnFixture();
    const spawns = new HuddleAgentSpawns({
      store: new HuddleSpawnStore(t.f.db),
      service: { create: t.create } as never,
      adapters: new AdapterRegistry([runtimeTestAdapter]),
      accounts: new AccountStore(t.f.db),
      paths: t.f.paths,
      runtimes: t.f.runtimes,
      turns: { inspect: () => null } as never,
      connections: { get: () => undefined } as never,
      controls: { stop: async () => {} } as never,
    });
    const error = await spawns
      .spawn(t.scope, t.request, new AbortController().signal, () => true)
      .then(
        () => null,
        (e: unknown) => e as Error,
      );
    expect(error?.message).toBe('create reached');
  });
});
