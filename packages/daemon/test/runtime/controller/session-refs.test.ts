import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { atomicPrivateJson } from '@puddle/shared/node';
import { runtimePriorRefs } from '../../../src/runtime/controller/session-refs.js';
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
