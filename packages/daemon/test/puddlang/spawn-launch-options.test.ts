import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONCURRENT_TEMPLATE, puddlangStartSchema, type Session } from '@puddle/shared';
import type { AgentAdapter, LaunchOpts } from '../../src/agents/adapter.js';
import { PuddlangOperations } from '../../src/puddlang/operations.js';
import { PuddlangStore } from '../../src/puddlang/store.js';
import type { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import { fakeAdapter, fixture } from '../helpers/daemon-fixtures.js';
import { peerGrantWorld } from '../helpers/peer-grant-world.js';

/**
 * Model and effort on a standalone puddlang spawn (peer agents X6, fork 107).
 * The programme's options reach `SessionService.create`, which checks them as
 * it checks a start and stores them with the chat, so its launch and every
 * resume pass them.
 */
const fixtures: ReturnType<typeof fixture>[] = [];
const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    f.service.beginShutdown();
    f.onboarding.dispose();
  }
  while (closers.length) await closers.pop()!();
});

function setup() {
  const calls: Array<{ kind: 'launch' | 'resume'; opts: LaunchOpts }> = [];
  const base = fakeAdapter();
  const adapter: AgentAdapter = {
    ...base,
    scriptedTurns: true,
    launchOptions: { models: [{ value: 'sonnet', label: 'Sonnet' }], efforts: ['low', 'high'] },
    launchArgs: (opts) => {
      calls.push({ kind: 'launch', opts });
      return base.launchArgs(opts);
    },
    resumeArgs: (ref, opts) => {
      calls.push({ kind: 'resume', opts });
      return base.resumeArgs(ref, opts);
    },
  } as AgentAdapter;
  const launch = vi.fn<RuntimeLauncher['launch']>(async () => {});
  const f = fixture({
    adapter,
    runtimeLauncher: { launch, launchOptionsSupported: () => true } as unknown as RuntimeLauncher,
  });
  fixtures.push(f);
  f.stores.accounts.setLoggedIn(f.ids.account, true);
  // The create the programme calls, which stops the spawn once the chat exists:
  // the test never waits for a runtime that the recorded launcher never starts.
  const created: Session[] = [];
  const create = vi.fn(async (...args: Parameters<typeof f.service.create>) => {
    created.push(await f.service.create(...args));
    throw new Error('created');
  });
  const service = Object.assign(Object.create(f.service) as typeof f.service, { create });
  const operations = new PuddlangOperations(
    { ...f.stores, adapters: f.adapters, service, worktrees: f.worktrees },
    f.ids.profile,
    puddlangStartSchema.parse({ id: randomUUID(), source: 'export default null', max_agents: 4 }),
    new AbortController().signal,
  );
  const spawn = (more: Record<string, unknown> = {}) =>
    operations
      .execute({ op: 'spawn', options: { agent: 'fake', project: f.ids.project, ...more } })
      .then(
        () => null,
        (error: unknown) => error as { status?: number; code?: string; message: string },
      );
  const provider = (call = 0) => launch.mock.calls[call]![2]!.provider!;
  return { f, launch, calls, create, created, spawn, provider };
}

describe('a standalone puddlang spawn', () => {
  it('passes the model and effort to create, which stores them', async () => {
    const t = setup();
    expect((await t.spawn({ model: 'sonnet', effort: 'high' }))?.message).toBe('created');
    expect(t.create.mock.calls[0]![0]).toMatchObject({ model: 'sonnet', effort: 'high' });
    expect(t.f.service.get(t.created[0]!.id)).toMatchObject({
      agent_model: 'sonnet',
      agent_effort: 'high',
    });
  });

  it('passes them on the launch and on every resume', async () => {
    const t = setup();
    await t.spawn({ model: 'sonnet', effort: 'low' });
    const session = t.created[0]!;
    expect(t.provider()).toMatchObject({ model: 'sonnet', effort: 'low' });
    t.f.stores.sessions.setAgentSessionRef(session.id, 'exact-ref');
    writeFileSync(join(t.f.stores.accounts.get(t.f.ids.account).config_dir, 'conv-exact-ref'), '');
    for (const round of [1, 2]) {
      t.f.stores.sessions.setStatus(session.id, 'exited');
      await t.f.service.resume(session.id);
      expect(t.provider(round)).toMatchObject({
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

  it("keeps the profile's folder note as its launch prompt (peer agents X37)", async () => {
    const t = setup();
    await t.spawn();
    expect(t.create.mock.calls[0]![4]).toBeUndefined();
    expect(t.calls[0]).toMatchObject({ kind: 'launch' });
    expect(t.calls[0]!.opts.prompt).toBe(DEFAULT_CONCURRENT_TEMPLATE);
    expect(t.provider().prompt).toBe(DEFAULT_CONCURRENT_TEMPLATE);
  });

  it('passes nothing new when the programme names neither', async () => {
    const t = setup();
    await t.spawn();
    const input = t.create.mock.calls[0]![0];
    expect(input).not.toHaveProperty('model');
    expect(input).not.toHaveProperty('effort');
    expect(t.f.service.get(t.created[0]!.id)).not.toHaveProperty('agent_model');
  });

  it('refuses an effort the agent does not take before any session exists', async () => {
    const t = setup();
    const before = t.f.stores.sessions.list({}).length;
    const error = await t.spawn({ model: 'sonnet', effort: 'max' });
    expect(error).toMatchObject({ status: 400, code: 'effort_unsupported' });
    expect(t.created).toHaveLength(0);
    expect(t.f.stores.sessions.list({}).length).toBe(before);
    expect(t.launch).not.toHaveBeenCalled();
  });
});

describe('the peer grant', () => {
  it('a chat a programme spawned with a model and effort gets none', async () => {
    const w = peerGrantWorld();
    closers.push(() => w.dispose());
    expect(await w.attach(w.launch(w.root))).not.toBeNull();
    const run = new PuddlangStore(w.db).create(
      w.profile.id,
      puddlangStartSchema.parse({ id: randomUUID(), source: 'export default null' }),
    ).run;
    const id = randomUUID();
    w.sessions.create(
      {
        id,
        project_id: w.project.id,
        account_id: w.account!.id,
        worktree_path: w.home,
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
      { runId: run.id, operationId: 1, profileId: w.profile.id },
    );
    const runtime = w.launch(id);
    expect(w.runtimes.automatedLaunch(runtime, id)).toBe('programme');
    expect(await w.attach(runtime)).toBeNull();
  });
});
