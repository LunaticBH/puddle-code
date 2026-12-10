import { randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import type { RuntimeLimit } from '@puddle/shared';
import { AccountStore } from '../../../src/db/stores/accounts.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';

type Fixture = ReturnType<typeof runtimeDatabase>;
const open: Fixture[] = [];
afterEach(async () => {
  for (const f of open.splice(0)) {
    await f.reconciler.close();
    f.db.close();
  }
});

function fixture(mode: 'interactive' | undefined = 'interactive'): Fixture {
  const f = runtimeDatabase(mode);
  open.push(f);
  return f;
}

const limitOn = (segment: string, source: RuntimeLimit['source'] = 'hook'): RuntimeLimit => ({
  id: randomUUID(),
  segment_id: segment,
  observed_at: '2026-12-05T10:00:00.000Z',
  source,
});

const setState = (f: Fixture, state: string) =>
  f.db
    .prepare('UPDATE runtime_bindings SET state = ? WHERE runtime_id = ?')
    .run(state, f.binding.runtime_id);

const reachedAt = (f: Fixture) => {
  const listed = f.sessions.list({ project_id: f.project.id }).find((s) => s.id === f.session.id)!;
  const single = f.sessions.get(f.session.id);
  expect(listed.limit_reached_at).toEqual(single.limit_reached_at);
  return single.limit_reached_at;
};

it('projects the open limit of the selected owner onto its session', () => {
  const f = fixture();
  expect(f.sessions.get(f.session.id)).not.toHaveProperty('limit_reached_at');
  const limit = limitOn(f.binding.active_segment_id!, 'screen');
  f.reconciler.limits.observe(f.binding.runtime_id, f.session.id, limit);
  expect(reachedAt(f)).toBe(limit.observed_at);
  for (const state of ['running', 'exited']) {
    setState(f, state);
    expect(reachedAt(f)).toBe(limit.observed_at);
  }
  // A cleared condition leaves no badge.
  f.reconciler.limits.observe(f.binding.runtime_id, f.session.id, null);
  expect(f.sessions.get(f.session.id)).not.toHaveProperty('limit_reached_at');
});

it('names the source of the limit it projects, and none without one (K1 review)', () => {
  const f = fixture();
  expect(f.sessions.limitSource(f.session.id)).toBeNull();
  for (const source of ['screen', 'status_row', 'hook'] as const) {
    f.reconciler.limits.observe(
      f.binding.runtime_id,
      f.session.id,
      limitOn(f.binding.active_segment_id!, source),
    );
    expect(f.sessions.limitSource(f.session.id)).toBe(source);
    f.reconciler.limits.observe(f.binding.runtime_id, f.session.id, null);
    expect(f.sessions.limitSource(f.session.id)).toBeNull();
  }
  // The same rule as the projection: a stop request hides it.
  f.reconciler.limits.observe(
    f.binding.runtime_id,
    f.session.id,
    limitOn(f.binding.active_segment_id!, 'hook'),
  );
  f.runtimes.requestStop(f.binding.runtime_id, f.session.id, f.binding.active_segment_id!);
  expect(reachedAt(f)).toBeUndefined();
  expect(f.sessions.limitSource(f.session.id)).toBeNull();
  expect(f.sessions.limitSource('no-such-session')).toBeNull();
});

it.each(['interrupted', 'failed'])(
  'ignores an open row whose owner ended without a final state (%s)',
  (state) => {
    const f = fixture();
    f.reconciler.limits.observe(
      f.binding.runtime_id,
      f.session.id,
      limitOn(f.binding.active_segment_id!),
    );
    setState(f, state);
    expect(reachedAt(f)).toBeUndefined();
  },
);

it('ignores a limit once a deliberate stop was requested', () => {
  const f = fixture();
  setState(f, 'running');
  f.reconciler.limits.observe(
    f.binding.runtime_id,
    f.session.id,
    limitOn(f.binding.active_segment_id!),
  );
  f.runtimes.requestStop(f.binding.runtime_id, f.session.id, f.binding.active_segment_id!);
  expect(reachedAt(f)).toBeUndefined();
});

it('ignores a limit of an owner that no longer serves the session', () => {
  const f = fixture();
  f.reconciler.limits.observe(
    f.binding.runtime_id,
    f.session.id,
    limitOn(f.binding.active_segment_id!),
  );
  expect(reachedAt(f)).toBeDefined();
  // A later launch selects another owner for the placement.
  f.db
    .prepare('UPDATE terminal_placements SET runtime_id = NULL WHERE session_id = ?')
    .run(f.session.id);
  expect(reachedAt(f)).toBeUndefined();
});

it('ignores a limit recorded for another segment or another account', () => {
  const f = fixture();
  const limit = limitOn(f.binding.active_segment_id!);
  f.reconciler.limits.observe(f.binding.runtime_id, f.session.id, limit);
  // The owner moved to a new segment before its next observation.
  f.db
    .prepare('UPDATE runtime_bindings SET active_segment_id = ? WHERE runtime_id = ?')
    .run(randomUUID(), f.binding.runtime_id);
  expect(reachedAt(f)).toBeUndefined();
  f.db
    .prepare('UPDATE runtime_bindings SET active_segment_id = ? WHERE runtime_id = ?')
    .run(limit.segment_id, f.binding.runtime_id);
  expect(reachedAt(f)).toBe(limit.observed_at);
  // A migration changes the session's account: the old account's limit no longer applies.
  const other = new AccountStore(f.db).create({
    profile_id: f.profile.id,
    agent_type: 'runtime-test',
    label: 'other',
    config_dir: `${f.home}-other`,
    skip_permissions_default: false,
  });
  f.sessions.setAccountId(f.session.id, other.id);
  expect(reachedAt(f)).toBeUndefined();
});

it('ignores a limit on an archived session', () => {
  const f = fixture();
  f.reconciler.limits.observe(
    f.binding.runtime_id,
    f.session.id,
    limitOn(f.binding.active_segment_id!),
  );
  f.sessions.setStatus(f.session.id, 'archived');
  expect(reachedAt(f)).toBeUndefined();
});
