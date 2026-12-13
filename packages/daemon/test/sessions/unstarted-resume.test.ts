import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentAdapter, LaunchOpts, UnstartedConversation } from '../../src/agents/adapter.js';
import { ApiError } from '../../src/http/errors.js';
import type { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import type { NoticeEvent } from '../../src/sessions/service.js';
import { fakeAdapter, fixture } from '../helpers/daemon-fixtures.js';

/**
 * K22: a placement whose native conversation has nothing to resume, and whose
 * id the agent will not start again either (a Gemini CLI 0.73.0 chat that was
 * never prompted). Resume keeps the placement, starts the agent in a new
 * conversation with a new id, records why, and sends no prompt in its place.
 */
const fixtures: ReturnType<typeof fixture>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    f.service.beginShutdown();
    f.onboarding.dispose();
  }
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function setup(
  options: { supported?: boolean; refuseLaunch?: boolean; failAfterIntent?: number } = {},
) {
  const { supported = true, refuseLaunch = false, failAfterIntent } = options;
  const calls: Array<{ kind: 'launch' | 'resume'; ref?: string; opts: LaunchOpts }> = [];
  const unstarted = new Map<string, UnstartedConversation>();
  const base = fakeAdapter();
  const adapter: AgentAdapter = {
    ...base,
    unstartedConversation: async (ref) => unstarted.get(ref) ?? null,
    resolveSessionRef: async (opts, account) =>
      opts.nativeSessionId ?? base.resolveSessionRef(opts, account),
    launchArgs: (opts) => {
      calls.push({ kind: 'launch', opts });
      return base.launchArgs(opts);
    },
    resumeArgs: (ref, opts) => {
      calls.push({ kind: 'resume', ref, opts });
      return base.resumeArgs(ref, opts);
    },
  };
  // As the real launcher: its guard and the check before intent, then intent.
  // `failAfterIntent` fails that launch call after its intent, as memory
  // admission, the supervisor or the owner can.
  // `hooks.beforeIntent` runs between the launcher's checks and the intent.
  let launches = 0;
  const hooks: { beforeIntent?: () => void } = {};
  const launch = vi.fn<RuntimeLauncher['launch']>(async (_session, _command, opts = {}) => {
    const call = launches++;
    opts.beforeLaunch?.({} as Parameters<NonNullable<typeof opts.beforeLaunch>>[0]);
    if (refuseLaunch) throw new Error('refused before intent');
    hooks.beforeIntent?.();
    opts.beforeIntent?.();
    if (call === failAfterIntent)
      throw new ApiError(503, 'runtime_memory_unavailable', 'Host memory admission is unavailable');
  });
  const freshRefsSupported = vi.fn(() => supported);
  const f = fixture({
    adapter,
    runtimeLauncher: {
      launch,
      freshRefsSupported,
      launchOptionsSupported: () => true,
    } as unknown as RuntimeLauncher,
  });
  fixtures.push(f);
  const options_ = (call: number) => launch.mock.calls[call]![2]!;
  const create = async () => {
    const session = await f.service.create({
      project_id: f.ids.project,
      account_id: f.ids.account,
      separate_branch: false,
      separate_worktree: false,
    });
    f.stores.sessions.setAgentSessionRef(session.id, 'old-ref');
    f.stores.sessions.setStatus(session.id, 'interrupted');
    // The fake's marker: the conversation exists.
    writeFileSync(join(f.stores.accounts.get(f.ids.account).config_dir, 'conv-old-ref'), '');
    return session;
  };
  return { f, launch, calls, unstarted, hooks, options: options_, create, freshRefsSupported };
}

describe('resume of a conversation that was never prompted (K22)', () => {
  it('starts a new conversation with a new id in the same placement, and says why', async () => {
    const { f, launch, calls, unstarted, options, create } = setup();
    const session = await create();
    unstarted.set('old-ref', 'empty');
    await f.service.resume(session.id);
    expect(launch).toHaveBeenCalledTimes(2);
    const provider = options(1).provider!;
    expect(provider.resume_ref).toBeUndefined();
    expect(provider.initial_ref).toMatch(UUID);
    expect(options(1).replacesRef).toBe('old-ref');
    // The interrupted note is not sent as the new chat's first prompt.
    expect(provider.prompt).toBeUndefined();
    expect(calls.at(-1)).toMatchObject({
      kind: 'launch',
      opts: { nativeSessionId: provider.initial_ref },
    });
    expect(calls.at(-1)!.opts.prompt).toBeUndefined();
    const after = f.service.get(session.id);
    expect(after.id).toBe(session.id);
    expect(after.agent_session_ref).toBe(provider.initial_ref);
    expect(
      f.stores.events.list(session.id).find((event) => event.type === 'session_ref_restarted')
        ?.payload,
    ).toEqual({ ref: provider.initial_ref, previous_ref: 'old-ref', reason: 'unstarted' });
  });

  // The catalogue lists no empty chat, so it marks the conversation missing.
  it('restarts even when the catalogue has marked the conversation missing', async () => {
    const { f, launch, unstarted, options, create } = setup();
    const session = await create();
    unstarted.set('old-ref', 'empty');
    for (let scan = 0; scan < 2; scan++)
      f.stores.conversations.completeSuccessfulScan(f.ids.account, new Set());
    expect(f.service.get(session.id).conversation_missing).toBe(true);
    await f.service.resume(session.id);
    expect(launch).toHaveBeenCalledTimes(2);
    expect(options(1).provider!.initial_ref).toMatch(UUID);
    expect(f.service.get(session.id).conversation_missing).toBeUndefined();
  });

  // Nothing saved under the id: the agent cannot resume it, but takes it again.
  it('starts a fresh conversation under the same ref when nothing holds it, and says so', async () => {
    const { f, launch, calls, unstarted, options, create } = setup();
    const session = await create();
    unstarted.set('old-ref', 'absent');
    for (let scan = 0; scan < 2; scan++)
      f.stores.conversations.completeSuccessfulScan(f.ids.account, new Set());
    const notices: NoticeEvent[] = [];
    f.service.on('notice', (notice: NoticeEvent) => notices.push(notice));
    await f.service.resume(session.id);
    expect(launch).toHaveBeenCalledTimes(2);
    const provider = options(1).provider!;
    expect(provider.resume_ref).toBeUndefined();
    expect(provider.initial_ref).toBe('old-ref');
    expect(provider.prompt).toBeUndefined();
    expect(calls.at(-1)).toMatchObject({ kind: 'launch', opts: { nativeSessionId: 'old-ref' } });
    expect(f.service.get(session.id).agent_session_ref).toBe('old-ref');
    expect(
      f.stores.events.list(session.id).find((event) => event.type === 'session_ref_restarted')
        ?.payload,
    ).toEqual({ ref: 'old-ref', previous_ref: 'old-ref', reason: 'absent' });
    expect(notices).toEqual([
      expect.objectContaining({
        level: 'warning',
        title: 'Started a new conversation',
        session: session.id,
      }),
    ]);
  });

  // A launch can still fail after the new ref was written just before its
  // intent. The agent saved nothing under that ref, so the next Resume starts
  // under it again rather than resuming an id no chat holds.
  it('starts again under the new ref after a launch that failed past its intent', async () => {
    const { f, launch, unstarted, options, create } = setup({ failAfterIntent: 1 });
    const session = await create();
    unstarted.set('old-ref', 'empty');
    await expect(f.service.resume(session.id)).rejects.toMatchObject({
      code: 'runtime_memory_unavailable',
    });
    const fresh = f.service.get(session.id).agent_session_ref!;
    expect(fresh).toMatch(UUID);
    unstarted.set(fresh, 'absent');
    await f.service.resume(session.id);
    expect(launch).toHaveBeenCalledTimes(3);
    expect(options(2).provider).toMatchObject({ initial_ref: fresh });
    expect(options(2).provider!.resume_ref).toBeUndefined();
    expect(f.service.get(session.id).agent_session_ref).toBe(fresh);
  });

  // The ref is checked again just before intent. A change refuses the
  // launch, and the user's kept message must still be there for the next Resume.
  it('keeps a kept continue message when the stored ref changed before intent', async () => {
    const { f, unstarted, hooks, create } = setup();
    const session = await create();
    unstarted.set('old-ref', 'empty');
    f.stores.sessions.keepContinue(session.id, 'Carry on');
    hooks.beforeIntent = () => f.stores.sessions.setAgentSessionRef(session.id, 'changed-ref');
    await expect(f.service.resume(session.id, { continuePending: true })).rejects.toMatchObject({
      code: 'conversation_changed',
    });
    expect(f.stores.sessions.pendingContinue(session.id)).toBe('Carry on');
    expect(f.service.get(session.id).agent_session_ref).toBe('changed-ref');
    expect(f.stores.events.list(session.id).map((event) => event.type)).not.toContain(
      'session_ref_restarted',
    );
  });

  it('resumes a conversation with something in it by its ref, as before', async () => {
    const { f, options, calls, create } = setup();
    const session = await create();
    await f.service.resume(session.id);
    expect(options(1).provider).toMatchObject({ resume_ref: 'old-ref' });
    expect(options(1).replacesRef).toBeUndefined();
    expect(calls.at(-1)).toMatchObject({ kind: 'resume', ref: 'old-ref' });
    expect(f.service.get(session.id).agent_session_ref).toBe('old-ref');
  });

  it('refuses before any change when the runtime cannot start a new id', async () => {
    const { f, launch, unstarted, create } = setup({ supported: false });
    const session = await create();
    unstarted.set('old-ref', 'empty');
    await expect(f.service.resume(session.id)).rejects.toMatchObject({
      status: 409,
      code: 'conversation_restart_unsupported',
    });
    expect(launch).toHaveBeenCalledTimes(1);
    expect(f.service.get(session.id).agent_session_ref).toBe('old-ref');
    expect(f.stores.events.list(session.id).map((event) => event.type)).not.toContain(
      'session_ref_restarted',
    );
  });

  it('keeps the old ref when the launch is refused before its intent', async () => {
    const { f, unstarted, create } = setup({ refuseLaunch: true });
    // The create launch is refused too: set up the row without it.
    const session = await create().catch(() => null);
    expect(session).toBeNull();
    const id = f.stores.sessions.list()[0]!.id;
    f.stores.sessions.setAgentSessionRef(id, 'old-ref');
    f.stores.sessions.setStatus(id, 'interrupted');
    writeFileSync(join(f.stores.accounts.get(f.ids.account).config_dir, 'conv-old-ref'), '');
    unstarted.set('old-ref', 'empty');
    await expect(f.service.resume(id)).rejects.toThrow('refused before intent');
    expect(f.service.get(id).agent_session_ref).toBe('old-ref');
    expect(f.stores.events.list(id).map((event) => event.type)).not.toContain(
      'session_ref_restarted',
    );
  });
});
