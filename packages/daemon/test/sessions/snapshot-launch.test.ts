import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import type { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import { fakeAdapter, fixture } from '../helpers/daemon-fixtures.js';

/**
 * K23 review, finding 1: Antigravity names no conversation through a
 * lifecycle channel, and an independent owner binds a ref only through one,
 * so the placement's ref stayed empty for the whole session and a later
 * Resume chose between conversations by the snapshot alone. The daemon now
 * captures the ref itself while the session runs: in a window after each
 * fresh launch (one launch at a time per account and folder), after a typed
 * line and on status changes.
 */
const fixtures: ReturnType<typeof fixture>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    f.service.beginShutdown();
    f.onboarding.dispose();
  }
});

function setup(
  options: {
    bySnapshot?: boolean;
    nativeSync?: 'full' | 'fallback';
    launchDelays?: number[];
  } = {},
) {
  const listed = new Set(['old']);
  const priors = new Map<string, ReadonlySet<string>>();
  /** What each launch opens, in order, and after how many milliseconds. */
  const opens: Array<{ conversation: string; afterMs: number } | null> = [];
  const base = fakeAdapter();
  const discover = vi.fn<NonNullable<AgentAdapter['discoverSessionRef']>>(
    async (_cwd, _account, context) => {
      if (context?.priorRefs === undefined) return null;
      const fresh = [...listed].filter(
        (id) => !context.priorRefs!.has(id) && !context.excludeRefs?.has(id),
      );
      return fresh.length === 1 ? fresh[0]! : null;
    },
  );
  const adapter: AgentAdapter = {
    ...base,
    capabilities: { ...base.capabilities, presetSessionId: false },
    ...(options.bySnapshot === false ? {} : { refsBySnapshot: true as const }),
    existingSessionRefs: async () => new Set(listed),
    discoverSessionRef: discover,
    sessionRefMatches: async () => true,
  };
  const launch = vi.fn<RuntimeLauncher['launch']>(async (session, _command, opts = {}) => {
    opts.beforeIntent?.();
    priors.set(session, new Set(opts.provider?.prior_refs ?? []));
    // What the reconciler records from the owner's first state, before the launch returns.
    if (options.nativeSync) f.stores.sessions.setNativeSync(session, options.nativeSync);
    const open = opens.shift();
    if (open) setTimeout(() => listed.add(open.conversation), open.afterMs);
  });
  const f = fixture({
    adapter,
    runtimeLauncher: {
      launch,
      providerListed: () => true,
      accountEnvSupported: () => true,
      launchOptionsSupported: () => true,
      freshRefsSupported: () => true,
    } as unknown as RuntimeLauncher,
    runtimePriorRefs: (id) => priors.get(id),
    runtimeRivalSnapshot: (id) => priors.get(id),
    snapshotCaptureDelays: {
      launch: options.launchDelays ?? [20, 20, 20, 20, 20],
      input: [5, 5, 5],
    },
  });
  fixtures.push(f);
  const create = () =>
    f.service.create({
      project_id: f.ids.project,
      account_id: f.ids.account,
      separate_branch: false,
      separate_worktree: false,
    });
  const ref = (id: string) => f.service.get(id).agent_session_ref;
  return { f, listed, priors, opens, discover, launch, create, ref };
}

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('capturing a conversation the launch snapshot alone tells apart (K23 review)', () => {
  it('captures the conversation a fresh launch opened, within its window', async () => {
    const { f, opens, create, ref } = setup();
    opens.push({ conversation: 'conv-a', afterMs: 5 });
    const changed = vi.fn();
    f.service.on('sessions-changed', changed);
    const session = await create();
    await vi.waitFor(() => expect(ref(session.id)).toBe('conv-a'));
    expect(f.stores.events.list(session.id)).toContainEqual(
      expect.objectContaining({ type: 'session_ref_captured' }),
    );
    expect(changed).toHaveBeenCalledWith({ projectIds: [session.project_id] });
  });

  it('holds a second launch in the folder until the first window has captured', async () => {
    const { opens, priors, create, ref } = setup();
    opens.push({ conversation: 'conv-a', afterMs: 30 }, { conversation: 'conv-b', afterMs: 5 });
    const a = await create();
    // A's conversation is not there yet: only the held launch sees it in its snapshot.
    const b = await create();
    expect(priors.get(b.id)).toEqual(new Set(['old', 'conv-a']));
    await vi.waitFor(() => expect(ref(b.id)).toBe('conv-b'));
    expect(ref(a.id)).toBe('conv-a');
  });

  it('captures after the owner types a line in the agent terminal', async () => {
    const { f, listed, opens, discover, create, ref } = setup();
    opens.push(null);
    const session = await create();
    await settle(150);
    listed.add('conv-a');
    const before = discover.mock.calls.length;
    f.service.observeInput(session.id, 'no line yet', 'agent');
    f.service.observeInput(session.id, 'ls\r', 'shell-1');
    await settle(50);
    expect(discover.mock.calls.length).toBe(before);
    expect(ref(session.id)).toBeNull();
    f.service.observeInput(session.id, 'start\r', 'agent');
    await vi.waitFor(() => expect(ref(session.id)).toBe('conv-a'));
  });

  it('takes a last look when the session exits', async () => {
    const { f, listed, opens, create, ref } = setup();
    opens.push(null);
    const session = await create();
    await settle(150);
    listed.add('conv-a');
    f.service.emit('status', { session: session.id, status: 'exited', last_activity_at: null });
    await vi.waitFor(() => expect(ref(session.id)).toBe('conv-a'));
  });

  it('leaves a placement whose sibling could own the conversation without one', async () => {
    const { f, listed, opens, create, ref } = setup();
    opens.push(null, null);
    const a = await create();
    const b = await create();
    await settle(150);
    listed.add('conv-x');
    f.service.observeInput(b.id, 'start\r', 'agent');
    await settle(80);
    expect(ref(a.id)).toBeNull();
    expect(ref(b.id)).toBeNull();
    // The owner archives the session that is not his: the other one captures.
    f.stores.sessions.setStatus(a.id, 'archived');
    f.service.observeInput(b.id, 'again\r', 'agent');
    await vi.waitFor(() => expect(ref(b.id)).toBe('conv-x'));
  });

  it('leaves an agent that names its own conversations to its lifecycle channel', async () => {
    const { f, opens, discover, create } = setup({ bySnapshot: false });
    opens.push({ conversation: 'conv-a', afterMs: 1 });
    const session = await create();
    f.service.observeInput(session.id, 'start\r', 'agent');
    await settle(100);
    expect(discover).not.toHaveBeenCalled();
    expect(f.service.get(session.id).agent_session_ref).toBeNull();
  });

  /**
   * K24 review, finding 2: the hooks of a session that synchronises natively
   * name its conversation, so nothing captures while its launch window waits
   * for them. Once the window has passed with no ref, the capture is the
   * fallback: a hook that never fires still leaves the placement its ref.
   */
  it('leaves the launch window to the hooks of a session that synchronises natively', async () => {
    // A window longer than the test: shutdown ends it.
    const { f, opens, discover, create } = setup({
      nativeSync: 'full',
      launchDelays: [60_000, 60_000],
    });
    opens.push({ conversation: 'conv-a', afterMs: 1 });
    const session = await create();
    await settle(50);
    f.service.observeInput(session.id, 'start\r', 'agent');
    f.service.emit('status', { session: session.id, status: 'running', last_activity_at: null });
    await settle(50);
    expect(discover).not.toHaveBeenCalled();
    expect(f.service.get(session.id).agent_session_ref).toBeNull();
  });

  it('captures at the end of the launch window when no hook named the conversation', async () => {
    const { opens, create, ref } = setup({ nativeSync: 'full' });
    opens.push({ conversation: 'conv-a', afterMs: 5 });
    const session = await create();
    await vi.waitFor(() => expect(ref(session.id)).toBe('conv-a'));
  });

  it('captures after a typed line once the launch window has passed with no hook', async () => {
    const { f, listed, opens, create, ref } = setup({ nativeSync: 'full' });
    opens.push(null);
    const session = await create();
    await settle(150);
    listed.add('conv-a');
    f.service.observeInput(session.id, 'start\r', 'agent');
    await vi.waitFor(() => expect(ref(session.id)).toBe('conv-a'));
  });

  it('captures nothing once a hook named the conversation', async () => {
    const { f, listed, opens, discover, create, ref } = setup({ nativeSync: 'full' });
    opens.push({ conversation: 'conv-a', afterMs: 1 });
    const session = await create();
    // What the reconciler records from the owner's SessionStart.
    f.stores.sessions.setAgentSessionRef(session.id, 'conv-hook');
    await settle(150);
    listed.add('conv-b');
    f.service.observeInput(session.id, 'start\r', 'agent');
    f.service.emit('status', { session: session.id, status: 'exited', last_activity_at: null });
    await settle(80);
    expect(discover).not.toHaveBeenCalled();
    expect(ref(session.id)).toBe('conv-hook');
  });

  it('still captures for a session whose hooks are not in place (K24)', async () => {
    const { opens, create, ref } = setup({ nativeSync: 'fallback' });
    opens.push({ conversation: 'conv-a', afterMs: 5 });
    const session = await create();
    await vi.waitFor(() => expect(ref(session.id)).toBe('conv-a'));
  });
});
