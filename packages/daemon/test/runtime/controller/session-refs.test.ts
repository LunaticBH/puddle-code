import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { atomicPrivateJson } from '@puddle/shared/node';
import {
  runtimePriorRefs,
  runtimeRivalSnapshot,
} from '../../../src/runtime/controller/session-refs.js';
import { SessionRefs } from '../../../src/sessions/session-refs.js';
import type { AgentAdapter } from '../../../src/agents/adapter.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';
import { runtimeTestAdapter } from '../../helpers/runtime-test-adapter.js';

it.each([
  { available: ['old', 'new'], result: 'new', accepted: true },
  { available: ['old', 'new', 'another-new'], result: 'new', accepted: false },
  { available: ['old'], result: 'old', accepted: false },
  { available: ['old', 'new'], result: 'old', accepted: false },
])(
  'uses private launch evidence to refuse ambiguous or pre-existing recovery: $available → $result',
  async ({ available, result, accepted }) => {
    const f = runtimeDatabase('interactive');
    try {
      f.launch.provider!.prior_refs = ['old'];
      atomicPrivateJson(join(f.directory, 'launch.json'), f.launch);
      f.runtimes.finish(f.binding.runtime_id, 'exited', () =>
        f.sessions.setStatus(f.session.id, 'exited'),
      );
      const snapshot = runtimePriorRefs(f.home, f.runtimes, f.session.id);
      expect(snapshot).toEqual(new Set(['old']));
      const discover = vi.fn<NonNullable<AgentAdapter['discoverSessionRef']>>(
        async (_cwd, _account, context) => {
          expect(context?.excludeRefs?.has('old')).toBe(true);
          return result;
        },
      );
      const adapter = {
        ...runtimeTestAdapter,
        existingSessionRefs: async () => new Set(available),
        discoverSessionRef: discover,
      };
      const refs = new SessionRefs(f);
      const resolved = refs.resolveForResume(
        f.sessions.get(f.session.id),
        f.account!,
        adapter,
        snapshot,
      );
      if (accepted) {
        await expect(resolved).resolves.toBe('new');
        expect(f.sessions.get(f.session.id).agent_session_ref).toBe('new');
      } else {
        await expect(resolved).rejects.toMatchObject({ code: 'conversation_missing' });
        expect(f.sessions.get(f.session.id).agent_session_ref).toBeNull();
      }
      f.launch.identity.incarnation = randomUUID();
      atomicPrivateJson(join(f.directory, 'launch.json'), f.launch);
      expect(() => runtimePriorRefs(f.home, f.runtimes, f.session.id)).toThrow('identity changed');
    } finally {
      await f.reconciler.close();
      f.db.close();
    }
  },
);

/**
 * K23: an adapter whose ids say nothing about their workspace or birth (the
 * Antigravity CLI) can only tell its launch's new conversation from the refs
 * the launch snapshot held. Late capture hands discovery that snapshot, and a
 * launch record that cannot be read hands it nothing rather than failing.
 */
it.each([
  { label: 'the launch snapshot', reader: () => new Set(['old']), expected: ['old'] },
  { label: 'no snapshot', reader: () => undefined, expected: undefined },
  {
    label: 'no snapshot when the launch record cannot be read',
    reader: () => {
      throw new Error('Runtime launch identity changed');
    },
    expected: undefined,
  },
])('gives late discovery $label', async ({ reader, expected }) => {
  const f = runtimeDatabase('interactive');
  try {
    const seen: Array<string[] | undefined> = [];
    const adapter = {
      ...runtimeTestAdapter,
      capabilities: { ...runtimeTestAdapter.capabilities, presetSessionId: false },
      discoverSessionRef: vi.fn<NonNullable<AgentAdapter['discoverSessionRef']>>(
        async (_cwd, _account, context) => {
          seen.push(context?.priorRefs === undefined ? undefined : [...context.priorRefs]);
          return 'new';
        },
      ),
      sessionRefMatches: async () => true,
    };
    const refs = new SessionRefs({ ...f, runtimePriorRefs: reader });
    await expect(refs.refreshAvailable(f.session, f.account!, adapter)).resolves.toBe(true);
    expect(seen).toEqual([expected]);
    expect(f.sessions.get(f.session.id).agent_session_ref).toBe('new');
    await refs.close();
  } finally {
    await f.reconciler.close();
    f.db.close();
  }
});

it('gives resume recovery the launch snapshot as well', async () => {
  const f = runtimeDatabase('interactive');
  try {
    const seen: Array<string[] | undefined> = [];
    const adapter = {
      ...runtimeTestAdapter,
      existingSessionRefs: async () => new Set(['old', 'new']),
      discoverSessionRef: vi.fn<NonNullable<AgentAdapter['discoverSessionRef']>>(
        async (_cwd, _account, context) => {
          seen.push(context?.priorRefs === undefined ? undefined : [...context.priorRefs]);
          return 'new';
        },
      ),
    };
    const refs = new SessionRefs(f);
    await expect(
      refs.resolveForResume(f.sessions.get(f.session.id), f.account!, adapter, new Set(['old'])),
    ).resolves.toBe('new');
    expect(seen).toEqual([['old']]);
    await refs.close();
  } finally {
    await f.reconciler.close();
    f.db.close();
  }
});

/**
 * K23 review: a launch snapshot holds every id that existed before it, while
 * a resume chooses only between this worktree's. An adapter whose snapshot is
 * wider than that names the narrower list through `resumeCandidates`.
 */
it('counts resume candidates from resumeCandidates when the adapter has it', async () => {
  const f = runtimeDatabase('interactive');
  try {
    const adapter = {
      ...runtimeTestAdapter,
      existingSessionRefs: async () => new Set(['old', 'new', 'elsewhere-new']),
      resumeCandidates: async () => new Set(['old', 'new']),
      discoverSessionRef: async () => 'new',
    };
    const refs = new SessionRefs(f);
    await expect(
      refs.resolveForResume(f.sessions.get(f.session.id), f.account!, adapter, new Set(['old'])),
    ).resolves.toBe('new');
    // Without it the snapshot's list is counted, as before.
    const { resumeCandidates: _narrow, ...wide } = adapter;
    f.sessions.setAgentSessionRef(f.session.id, null);
    await expect(
      refs.resolveForResume(f.sessions.get(f.session.id), f.account!, wide, new Set(['old'])),
    ).rejects.toMatchObject({ code: 'conversation_missing' });
    await refs.close();
  } finally {
    await f.reconciler.close();
    f.db.close();
  }
});

/**
 * K23 review, finding 1: an agent that names no conversation itself
 * (`refsBySnapshot`, Antigravity) leaves every placement of the account in a
 * folder unresolved until the daemon captures one. A conversation that
 * appeared after two of those launches could be either's, so neither claims
 * it while the other is unresolved: not at a live capture, not at a Resume.
 */
type RuntimeFixture = ReturnType<typeof runtimeDatabase>;

function sibling(f: RuntimeFixture, worktree = f.session.worktree_path) {
  return f.sessions.create({
    id: randomUUID(),
    project_id: f.project.id,
    account_id: f.account!.id,
    worktree_path: worktree,
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    branch_owned: false,
    kind: 'agent',
    agent_type: f.account!.agent_type,
    agent_mode: 'interactive',
    title: null,
    skip_permissions: false,
  });
}

function snapshotAdapter(found = 'new'): AgentAdapter {
  return {
    ...runtimeTestAdapter,
    refsBySnapshot: true,
    existingSessionRefs: async () => new Set(['old', found]),
    discoverSessionRef: async (_cwd, _account, context) =>
      context?.excludeRefs?.has(found) ? null : found,
    sessionRefMatches: async () => true,
  };
}

async function withRefs(
  snapshots: (f: RuntimeFixture) => Map<string, ReadonlySet<string> | null>,
  body: (f: RuntimeFixture, refs: SessionRefs) => Promise<void>,
) {
  const f = runtimeDatabase('interactive');
  try {
    const recorded = snapshots(f);
    const refs = new SessionRefs({
      ...f,
      runtimePriorRefs: (id) => recorded.get(id) ?? undefined,
      runtimeRivalSnapshot: (id) => recorded.get(id),
    });
    await body(f, refs);
    await refs.close();
  } finally {
    await f.reconciler.close();
    f.db.close();
  }
}

it('refuses to resume onto a conversation an unresolved sibling could have opened', async () => {
  let rival = '';
  await withRefs(
    (f) => {
      rival = sibling(f).id;
      return new Map([
        [f.session.id, new Set(['old'])],
        [rival, new Set(['old'])],
      ]);
    },
    async (f, refs) => {
      const adapter = snapshotAdapter();
      const resume = () =>
        refs.resolveForResume(f.sessions.get(f.session.id), f.account!, adapter, new Set(['old']));
      await expect(resume()).rejects.toMatchObject({ code: 'conversation_ambiguous' });
      expect(f.sessions.get(f.session.id).agent_session_ref).toBeNull();
      expect(f.events.list(f.session.id).map((e) => e.type)).not.toContain('session_ref_recovered');
      // Archiving the other placement says it was not the one: the Resume may choose.
      f.sessions.setStatus(rival, 'archived');
      await expect(resume()).resolves.toBe('new');
    },
  );
});

it.each([
  { label: 'launched before it appeared', snapshot: new Set(['old']), captured: false },
  { label: 'whose launch record cannot be read', snapshot: null, captured: false },
  { label: 'whose launch already held it', snapshot: new Set(['old', 'new']), captured: true },
  { label: 'that no owner ever launched', snapshot: undefined, captured: true },
])(
  'captures a live conversation only when no unresolved sibling $label could own it',
  async ({ snapshot, captured }) => {
    await withRefs(
      (f) => {
        const recorded = new Map<string, ReadonlySet<string> | null>([
          [f.session.id, new Set(['old'])],
        ]);
        const rival = sibling(f).id;
        if (snapshot !== undefined) recorded.set(rival, snapshot);
        return recorded;
      },
      async (f, refs) => {
        await expect(
          refs.refreshAvailable(f.sessions.get(f.session.id), f.account!, snapshotAdapter()),
        ).resolves.toBe(captured);
        expect(f.sessions.get(f.session.id).agent_session_ref).toBe(captured ? 'new' : null);
      },
    );
  },
);

it.each([
  {
    label: 'one with its own conversation',
    prepare: (f: RuntimeFixture, id: string) => f.sessions.setAgentSessionRef(id, 'theirs'),
  },
  {
    label: 'an archived one',
    prepare: (f: RuntimeFixture, id: string) => f.sessions.setStatus(id, 'archived'),
  },
])('does not count $label as a sibling', async ({ prepare }) => {
  await withRefs(
    (f) => {
      const rival = sibling(f).id;
      prepare(f, rival);
      return new Map([
        [f.session.id, new Set(['old'])],
        [rival, new Set(['old'])],
      ]);
    },
    async (f, refs) => {
      await expect(
        refs.refreshAvailable(f.sessions.get(f.session.id), f.account!, snapshotAdapter()),
      ).resolves.toBe(true);
    },
  );
});

it('does not count a placement in another folder as a sibling', async () => {
  await withRefs(
    (f) => {
      const rival = sibling(f, join(f.session.worktree_path, 'elsewhere')).id;
      return new Map([
        [f.session.id, new Set(['old'])],
        [rival, new Set(['old'])],
      ]);
    },
    async (f, refs) => {
      await expect(
        refs.refreshAvailable(f.sessions.get(f.session.id), f.account!, snapshotAdapter()),
      ).resolves.toBe(true);
    },
  );
});

it('leaves an agent that names its own conversations to its existing capture', async () => {
  await withRefs(
    (f) => {
      const rival = sibling(f).id;
      return new Map([
        [f.session.id, new Set(['old'])],
        [rival, new Set(['old'])],
      ]);
    },
    async (f, refs) => {
      const { refsBySnapshot: _flag, ...named } = snapshotAdapter();
      await expect(
        refs.refreshAvailable(f.sessions.get(f.session.id), f.account!, named),
      ).resolves.toBe(true);
    },
  );
});

/**
 * K24: Antigravity's hooks name the conversation of a natively synchronised
 * session, and the live capture stands aside for it. A session whose hook
 * never fired still takes its first ref from the launch snapshot at Resume,
 * and an ambiguous one is still refused rather than guessed.
 */
it('recovers at Resume a natively synchronised placement its hook never named (K24)', async () => {
  await withRefs(
    (f) => new Map([[f.session.id, new Set(['old'])]]),
    async (f, refs) => {
      f.sessions.setNativeSync(f.session.id, 'full');
      await expect(
        refs.resolveForResume(
          f.sessions.get(f.session.id),
          f.account!,
          snapshotAdapter(),
          new Set(['old']),
        ),
      ).resolves.toBe('new');
      expect(f.sessions.get(f.session.id).agent_session_ref).toBe('new');
    },
  );
});

it('refuses an ambiguous Resume of a natively synchronised placement (K24)', async () => {
  await withRefs(
    (f) => new Map([[f.session.id, new Set(['old'])]]),
    async (f, refs) => {
      f.sessions.setNativeSync(f.session.id, 'full');
      const adapter: AgentAdapter = {
        ...snapshotAdapter(),
        existingSessionRefs: async () => new Set(['old', 'new', 'another-new']),
        discoverSessionRef: async () => null,
      };
      await expect(
        refs.resolveForResume(f.sessions.get(f.session.id), f.account!, adapter, new Set(['old'])),
      ).rejects.toMatchObject({ code: 'conversation_missing' });
      expect(f.sessions.get(f.session.id).agent_session_ref).toBeNull();
    },
  );
});

it('reads a sibling launch snapshot only for a placement an owner launched', async () => {
  const f = runtimeDatabase('interactive');
  try {
    const unlaunched = sibling(f).id;
    expect(runtimeRivalSnapshot(f.home, f.runtimes, unlaunched)).toBeUndefined();
    // The fixture's owner recorded no snapshot: it could have opened anything.
    expect(runtimeRivalSnapshot(f.home, f.runtimes, f.session.id)).toBeNull();
    f.launch.provider!.prior_refs = ['old'];
    atomicPrivateJson(join(f.directory, 'launch.json'), f.launch);
    expect(runtimeRivalSnapshot(f.home, f.runtimes, f.session.id)).toEqual(new Set(['old']));
    f.launch.identity.incarnation = randomUUID();
    atomicPrivateJson(join(f.directory, 'launch.json'), f.launch);
    expect(runtimeRivalSnapshot(f.home, f.runtimes, f.session.id)).toBeNull();
  } finally {
    await f.reconciler.close();
    f.db.close();
  }
});

/**
 * The launch window: snapshot, spawn and a bounded capture run one launch at
 * a time per account and folder, so the second launch's snapshot holds the
 * first one's conversation. The caller waits for its spawn, never the window.
 */
it('serialises snapshot launches in one folder behind the first window', async () => {
  let snapshots = new Map<string, ReadonlySet<string> | null>();
  await withRefs(
    () => (snapshots = new Map()),
    async (f, refs) => {
      const order: string[] = [];
      const listed = new Set(['old']);
      const a = f.sessions.get(f.session.id);
      const b = sibling(f);
      const adapter: AgentAdapter = {
        ...snapshotAdapter(),
        existingSessionRefs: async () => new Set(listed),
        discoverSessionRef: async (_cwd, _account, context) => {
          order.push(`attempt ${context?.sessionId === a.id ? 'A' : 'B'}`);
          const fresh = [...listed].filter(
            (id) => !context?.priorRefs?.has(id) && !context?.excludeRefs?.has(id),
          );
          return fresh.length === 1 ? fresh[0]! : null;
        },
      };
      const launch = (session: typeof b, name: string, conversation: string) =>
        refs
          .launchBySnapshot(
            session,
            f.account!,
            adapter,
            async () => {
              snapshots.set(session.id, new Set(listed));
              order.push(`spawn ${name}`);
              listed.add(conversation);
            },
            () => order.push(`captured ${name}`),
            [1, 1, 1],
          )
          .then(() => order.push(`returned ${name}`));
      await Promise.all([launch(a, 'A', 'conv-a'), launch(b, 'B', 'conv-b')]);
      await vi.waitFor(() => expect(order).toContain('captured B'));
      expect(order.slice(0, 4)).toEqual(['spawn A', 'returned A', 'attempt A', 'captured A']);
      expect(order.indexOf('spawn B')).toBeGreaterThan(order.indexOf('captured A'));
      expect(snapshots.get(b.id)).toEqual(new Set(['old', 'conv-a']));
      expect(f.sessions.get(a.id).agent_session_ref).toBe('conv-a');
      expect(f.sessions.get(b.id).agent_session_ref).toBe('conv-b');
    },
  );
});

it('stops a launch window at shutdown and reports a failed spawn to its caller', async () => {
  await withRefs(
    (f) => new Map([[f.session.id, new Set(['old'])]]),
    async (f, refs) => {
      let attempts = 0;
      const adapter: AgentAdapter = {
        ...snapshotAdapter(),
        discoverSessionRef: async () => {
          attempts++;
          return null;
        },
      };
      await refs.launchBySnapshot(
        f.sessions.get(f.session.id),
        f.account!,
        adapter,
        async () => {},
        () => {},
        [1, 60_000, 60_000],
      );
      await vi.waitFor(() => expect(attempts).toBe(1));
      refs.beginShutdown();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(attempts).toBe(1);
      const other = sibling(f);
      const fresh = new SessionRefs(f);
      await expect(
        fresh.launchBySnapshot(
          other,
          f.account!,
          adapter,
          async () => {
            throw new Error('spawn refused');
          },
          () => {},
          [1],
        ),
      ).rejects.toThrow('spawn refused');
      // The failed launch released the folder: the next one spawns.
      let spawned = false;
      await fresh.launchBySnapshot(
        other,
        f.account!,
        adapter,
        async () => {
          spawned = true;
        },
        () => {},
        [],
      );
      expect(spawned).toBe(true);
      await fresh.close();
    },
  );
});

/**
 * K24 review, finding 2: the hooks of a session that synchronises natively
 * name its conversation, so its launch window looks only once the window has
 * passed with no ref. A hook that never fired then still leaves the placement
 * with its ref, captured live.
 */
it('waits out the launch window for the hooks of a natively synchronised session', async () => {
  await withRefs(
    (f) => new Map([[f.session.id, new Set(['old'])]]),
    async (f, refs) => {
      const session = () => f.sessions.get(f.session.id);
      let found: string | null = null;
      let attempts = 0;
      const adapter: AgentAdapter = {
        ...snapshotAdapter(),
        discoverSessionRef: async () => {
          attempts++;
          return found;
        },
      };
      const window = async (onCaptured: () => void = () => {}) => {
        attempts = 0;
        const open: boolean[] = [];
        await refs.launchBySnapshot(
          session(),
          f.account!,
          adapter,
          async () => {
            open.push(refs.inLaunchWindow(f.session.id));
          },
          onCaptured,
          [1, 1, 1],
        );
        await vi.waitFor(() => expect(refs.inLaunchWindow(f.session.id)).toBe(false));
        expect(open).toEqual([true]);
      };
      // Without its hooks every step looks.
      f.sessions.setNativeSync(f.session.id, 'fallback');
      await window();
      expect(attempts).toBe(3);
      // With them only the last one does, once no hook named the conversation.
      f.sessions.setNativeSync(f.session.id, 'full');
      await window();
      expect(attempts).toBe(1);
      expect(session().agent_session_ref).toBeNull();
      found = 'new';
      const captured = vi.fn();
      await window(captured);
      expect(attempts).toBe(1);
      expect(captured).toHaveBeenCalledOnce();
      expect(session().agent_session_ref).toBe('new');
    },
  );
});
