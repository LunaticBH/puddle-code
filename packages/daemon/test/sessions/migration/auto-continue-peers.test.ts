import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { MigrationPreflight, RuntimeLimit } from '@puddle/shared';
import { digest } from '@puddle/shared/node';
import { AutoContinueStore } from '../../../src/db/stores/auto-continue.js';
import { peerCreationCaller } from '../../../src/peers/creation-caller.js';
import {
  AutoContinue,
  type AutoContinueDeps,
} from '../../../src/sessions/migration/auto-continue.js';
import { LimitAlerts } from '../../../src/sessions/migration/limit-alert.js';
import type { ContinueTargetSelection } from '../../../src/sessions/migration/target.js';
import type { NoticeEvent } from '../../../src/sessions/service.js';
import { peerGrantWorld, type PeerGrantWorld } from '../../helpers/peer-grant-world.js';

/**
 * Chats a peer started stay out of automatic continue while open question 14
 * of the peer agents plan stands at its default (D16, X28). An automatic move
 * would interrupt the caller's ask with a continue message the caller did not
 * write, so the caller decides. Real stores and real `peer_links` rows written
 * through the peer creation caller, with target selection, the preflight and
 * the migration injected, as in `auto-continue-coordinator.test.ts`.
 */

const NOW = Date.parse('2026-12-22T12:00:00.000Z');

const nothing: MigrationPreflight = {
  busy: false,
  processes: [],
  omitted: 0,
  reason: null,
  fingerprint: 'f'.repeat(64),
};

const worlds: PeerGrantWorld[] = [];
const coordinators: AutoContinue[] = [];
afterEach(async () => {
  for (const coordinator of coordinators.splice(0)) coordinator.close();
  for (const world of worlds.splice(0)) await world.dispose();
});

function setup() {
  const w = peerGrantWorld();
  worlds.push(w);
  const directory = join(w.home, 'target');
  mkdirSync(directory, { mode: 0o700 });
  const target = w.accounts.create({
    profile_id: w.profile.id,
    agent_type: 'runtime-test',
    label: 'target',
    config_dir: directory,
    skip_permissions_default: false,
  });
  w.profiles.patchSettings(w.profile.id, { autoContinue: true });
  const store = new AutoContinueStore(w.db);
  const notices: NoticeEvent[] = [];
  const selected: ContinueTargetSelection = {
    target: {
      account_id: target.id,
      outcome: 'selected',
      remaining_percentage: 80,
      usage_source: 'usage',
    },
    reason: 'selected',
    candidates: [],
  };
  const deps = {
    store,
    sessions: w.sessions,
    accounts: w.accounts,
    profiles: w.profiles,
    reconciler: w.reconciler,
    ready: () => true,
    selectTarget: vi.fn(async () => selected),
    preflight: vi.fn(async (_id: string) => nothing),
    migrate: vi.fn<AutoContinueDeps['migrate']>(async () => {}),
    notice: (event: NoticeEvent) => notices.push(event),
    now: () => NOW,
    pollMs: 60_000,
  } satisfies AutoContinueDeps;

  /** A chat continued by a hand-over move of `source`, keeping its caller, depth and root. */
  const moved = (source: string): string => {
    const id = randomUUID();
    const requestId = randomUUID();
    w.sessions.create(
      {
        id,
        project_id: w.project.id,
        account_id: w.account!.id,
        worktree_path: join(w.home, 'worktrees', id),
        base_branch: 'main',
        branch: 'main',
        separate_branch: false,
        kind: 'agent',
        agent_type: 'runtime-test',
        agent_mode: 'interactive',
        title: null,
        skip_permissions: false,
      },
      undefined,
      peerCreationCaller(w.links, {
        kind: 'move',
        profileId: w.profile.id,
        sourceSessionId: source,
        access: 'write',
        lifetime: 'caller',
        intentDigest: digest(requestId),
      }),
    );
    return id;
  };

  /**
   * Starts a live owner for `sessionId`, waiting for input after a turn that
   * met its usage limit, and records that limit as the hook reported it.
   */
  const limited = (sessionId: string) => {
    const runtimeId = w.launch(sessionId);
    w.db
      .prepare("UPDATE runtime_bindings SET state = 'running' WHERE runtime_id = ?")
      .run(runtimeId);
    w.sessions.setStatus(sessionId, 'waiting_input');
    const binding = w.runtimes.get(runtimeId)!;
    const limit: RuntimeLimit = {
      id: randomUUID(),
      segment_id: binding.active_segment_id!,
      observed_at: new Date(NOW).toISOString(),
      source: 'hook',
    };
    w.reconciler.limits.observe(runtimeId, sessionId, limit);
    return { runtimeId, sessionId, limitId: limit.id };
  };

  const start = () => {
    const coordinator = new AutoContinue(deps);
    coordinators.push(coordinator);
    return coordinator;
  };
  const decision = (row: { runtimeId: string; limitId: string }) => store.outcome(row);
  const migrated = () => deps.migrate.mock.calls.map(([id]) => id);
  return { w, target, store, notices, deps, moved, limited, start, decision, migrated };
}

it('never switches a limited child or types a continue message into it', async () => {
  const f = setup();
  const child = f.w.chat(f.w.root);
  const limit = f.limited(child);
  expect(f.store.isPending(limit)).toBe(false);

  await f.start().flush();

  expect(f.deps.migrate).not.toHaveBeenCalled();
  // Nothing was looked at: no process table read, no account probed.
  expect(f.deps.preflight).not.toHaveBeenCalled();
  expect(f.deps.selectTarget).not.toHaveBeenCalled();
  expect(f.decision(limit)).toBeNull();
  expect(f.notices).toEqual([]);
  expect(f.w.sessions.get(child).account_id).toBe(f.w.account!.id);
});

it('still switches an ordinary limited chat of the same profile beside a limited child', async () => {
  const f = setup();
  const child = f.limited(f.w.chat(f.w.root));
  const ordinary = f.limited(f.w.chat());

  await f.start().flush();

  expect(f.migrated()).toEqual([ordinary.sessionId]);
  const [, target, , options] = f.deps.migrate.mock.calls[0]!;
  expect(target).toBe(f.target.id);
  expect(options.prompt).toBe('Continue.');
  expect(f.decision(ordinary)?.outcome).toBe('switched');
  expect(f.decision(child)).toBeNull();
});

it('still switches a limited caller, whose children stay its own', async () => {
  const f = setup();
  const children = [f.w.chat(f.w.root), f.w.chat(f.w.root)];
  const caller = f.limited(f.w.root);

  await f.start().flush();

  expect(f.migrated()).toEqual([caller.sessionId]);
  expect(f.deps.migrate.mock.calls[0]![3].prompt).toBe('Continue.');
  expect(f.decision(caller)?.outcome).toBe('switched');
  for (const child of children) expect(f.w.links.get(child)?.caller_session_id).toBe(f.w.root);
});

it('also leaves a child continued by a move, which keeps its caller', async () => {
  const f = setup();
  const child = f.w.chat(f.w.root);
  const continued = f.moved(child);
  expect(f.w.links.get(continued)).toMatchObject({ kind: 'move', caller_session_id: f.w.root });
  const limit = f.limited(continued);

  await f.start().flush();

  expect(f.deps.migrate).not.toHaveBeenCalled();
  expect(f.decision(limit)).toBeNull();
});

it('delivers a limited child its usage limit notification at once', () => {
  const f = setup();
  const alerts = new LimitAlerts({
    store: f.store,
    sessions: f.w.sessions,
    accounts: f.w.accounts,
    profiles: f.w.profiles,
    now: () => NOW,
  });
  const child = f.limited(f.w.chat(f.w.root));
  const caller = f.limited(f.w.root);

  // The caller's notification waits for automatic continue, the child's does not.
  expect(alerts.alert(caller)).toEqual({ kind: 'hold' });
  expect(alerts.alert(child)).toEqual({ kind: 'now' });
});

it('holds no finished huddle runtime for a limited child', () => {
  const f = setup();
  const child = f.limited(f.w.chat(f.w.root));
  const ordinary = f.limited(f.w.chat());

  expect(f.store.cleanupHold(ordinary.runtimeId)).toBe(true);
  expect(f.store.cleanupHold(child.runtimeId)).toBe(false);
});
