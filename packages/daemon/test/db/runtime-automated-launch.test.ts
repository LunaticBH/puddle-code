import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { RuntimeIdentity } from '@puddle/shared';
import { RUNTIME_PROTOCOL_VERSION } from '@puddle/shared';
import { runtimeDatabase } from '../helpers/runtime-database.js';

/**
 * `RuntimeStore.automatedLaunch` (memory and history M12a): whether a runtime
 * was launched by a puddlang programme, a huddle spawn or a huddle lifecycle
 * node, read from committed rows only (contract S3, T6, T18).
 */
type Fixture = ReturnType<typeof runtimeDatabase>;

async function withFixture(test: (f: Fixture) => void | Promise<void>) {
  const f = runtimeDatabase('interactive');
  try {
    await test(f);
  } finally {
    await f.reconciler.close();
    f.db.close();
  }
}

/** A new placement in the fixture's project, as session creation makes one. */
function placement(f: Fixture): string {
  const id = randomUUID();
  return f.sessions.create({
    id,
    project_id: f.project.id,
    account_id: f.account!.id,
    // Each placement has its own canonical worktree (sessions are unique on it).
    worktree_path: join(f.home, 'worktrees', id),
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    branch_owned: true,
    kind: 'agent',
    agent_type: 'runtime-test',
    agent_mode: 'interactive',
    title: null,
    skip_permissions: false,
  }).id;
}

/** A runtime prepared for `sessionId`, as every launch prepares one (auto-resume and Resume alike). */
function launch(f: Fixture, sessionId: string): string {
  const identity: RuntimeIdentity = {
    ...f.launch.identity,
    runtime_id: randomUUID(),
    incarnation: randomUUID(),
    launch_id: randomUUID(),
    session_id: sessionId,
    canonical_worktree_path: (
      f.db.prepare('SELECT canonical_worktree_path FROM sessions WHERE id = ?').get(sessionId) as {
        canonical_worktree_path: string;
      }
    ).canonical_worktree_path,
  };
  return f.runtimes.prepare({
    identity,
    build: 'runtime-test',
    protocol: RUNTIME_PROTOCOL_VERSION,
    releasePath: f.directory,
  }).runtime_id;
}

function programmeSpawn(f: Fixture, sessionId: string, runtimeId: string | null): void {
  const run = randomUUID();
  const now = new Date().toISOString();
  f.db
    .prepare(
      `INSERT INTO puddlang_runs (id, profile_id, source_hash, submission, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(run, f.profile.id, 'a'.repeat(64), '{}', 'running', now, now);
  f.db
    .prepare(
      'INSERT INTO puddlang_runtime_spawns (run_id, operation_id, session_id, runtime_id) VALUES (?, 1, ?, ?)',
    )
    .run(run, sessionId, runtimeId);
}

function huddleSpawn(f: Fixture, sessionId: string, runtimeId: string | null): void {
  f.db
    .prepare(
      `INSERT INTO huddle_runtime_spawns
      (owner_runtime_id, operation_id, execution_id, invocation_id, intent, session_id, runtime_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      f.binding.runtime_id,
      randomUUID(),
      randomUUID(),
      randomUUID(),
      '{}',
      sessionId,
      runtimeId,
    );
}

function huddleLifecycle(f: Fixture, sessionId: string, runtimeId: string): void {
  f.db
    .prepare(
      `INSERT INTO huddle_session_operations
      (owner_runtime_id, operation_id, intent, session_id, runtime_id) VALUES (?, ?, ?, ?, ?)`,
    )
    .run(f.binding.runtime_id, randomUUID(), '{}', sessionId, runtimeId);
}

const automated = (f: Fixture, runtimeId: string) =>
  f.runtimes.automatedLaunch(runtimeId, f.runtimes.get(runtimeId)!.launch_session_id);

it('answers null for a runtime the owner launched', () =>
  withFixture((f) => {
    expect(automated(f, f.binding.runtime_id)).toBeNull();
    expect(automated(f, launch(f, placement(f)))).toBeNull();
  }));

it('names each kind from the runtime id each table binds', () =>
  withFixture((f) => {
    const programme = launch(f, placement(f));
    programmeSpawn(f, f.runtimes.get(programme)!.launch_session_id, programme);
    const spawned = launch(f, placement(f));
    huddleSpawn(f, f.runtimes.get(spawned)!.launch_session_id, spawned);
    const resumed = placement(f);
    const lifecycle = launch(f, resumed);
    huddleLifecycle(f, resumed, lifecycle);
    expect(automated(f, programme)).toBe('programme');
    expect(automated(f, spawned)).toBe('huddle_spawn');
    expect(automated(f, lifecycle)).toBe('huddle_lifecycle');
  }));

it.each(['programme', 'huddle_spawn'] as const)(
  'names every runtime of a placement a %s spawned, first, auto-resumed and resumed by the owner',
  (kind) =>
    withFixture((f) => {
      const spawnedPlacement = placement(f);
      const first = launch(f, spawnedPlacement);
      if (kind === 'programme') programmeSpawn(f, spawnedPlacement, first);
      else huddleSpawn(f, spawnedPlacement, first);
      f.runtimes.finish(first, 'exited', () => {});
      // Auto-resume and the owner's Resume both prepare a new runtime in the
      // same placement. Neither is named in any spawn row's runtime id.
      const autoResumed = launch(f, spawnedPlacement);
      f.runtimes.finish(autoResumed, 'exited', () => {});
      const ownerResumed = launch(f, spawnedPlacement);
      for (const id of [first, autoResumed, ownerResumed]) expect(automated(f, id)).toBe(kind);
      // A runtime of another placement of the same project is the owner's.
      expect(automated(f, launch(f, placement(f)))).toBeNull();
    }),
);

it('reads a spawn row whose runtime is not bound yet by its placement', () =>
  withFixture((f) => {
    const queued = placement(f);
    programmeSpawn(f, queued, null);
    const late = placement(f);
    huddleSpawn(f, late, null);
    expect(f.runtimes.automatedLaunch(randomUUID(), queued)).toBe('programme');
    expect(f.runtimes.automatedLaunch(randomUUID(), late)).toBe('huddle_spawn');
  }));

it('reads the runtime ids first, in table order, then the placement', () =>
  withFixture((f) => {
    // A programme row naming the runtime wins over a lifecycle row naming it.
    const both = placement(f);
    const programme = launch(f, both);
    programmeSpawn(f, both, programme);
    huddleLifecycle(f, both, programme);
    expect(automated(f, programme)).toBe('programme');
    // A huddle spawn row naming the runtime wins over a lifecycle row.
    const spawnedPlacement = placement(f);
    const spawned = launch(f, spawnedPlacement);
    huddleSpawn(f, spawnedPlacement, spawned);
    const other = launch(f, placement(f));
    huddleLifecycle(f, f.runtimes.get(other)!.launch_session_id, spawned);
    expect(automated(f, spawned)).toBe('huddle_spawn');
    // A lifecycle row naming the runtime wins over a programme row naming its placement.
    const programmePlacement = placement(f);
    programmeSpawn(f, programmePlacement, null);
    const resumed = launch(f, programmePlacement);
    huddleLifecycle(f, programmePlacement, resumed);
    expect(automated(f, resumed)).toBe('huddle_lifecycle');
    // Of the two placement reads, the programme's comes first.
    const shared = placement(f);
    programmeSpawn(f, shared, null);
    huddleSpawn(f, shared, null);
    expect(f.runtimes.automatedLaunch(randomUUID(), shared)).toBe('programme');
  }));

function peerLink(f: Fixture, sessionId: string, callerSessionId: string): void {
  f.db
    .prepare(
      `INSERT INTO peer_links (session_id, profile_id, caller_session_id, root_session_id, depth,
      kind, pattern, access, lifetime, created_at)
      VALUES (?, ?, ?, ?, 1, 'child', 'delegate', 'read', 'caller', ?)`,
    )
    .run(sessionId, f.profile.id, callerSessionId, callerSessionId, new Date().toISOString());
}

it('names every runtime of a peer placement, read after the spawn rows (peer agents X8)', () =>
  withFixture((f) => {
    const child = placement(f);
    peerLink(f, child, f.session.id);
    const first = launch(f, child);
    f.runtimes.finish(first, 'exited', () => {});
    const resumed = launch(f, child);
    for (const id of [first, resumed]) expect(automated(f, id)).toBe('peer');
    expect(f.runtimes.automatedLaunch(randomUUID(), child)).toBe('peer');
    // The caller that started it stays the owner's.
    expect(automated(f, f.binding.runtime_id)).toBeNull();
    // A spawn row of the same placement is read first.
    const spawned = placement(f);
    peerLink(f, spawned, f.session.id);
    huddleSpawn(f, spawned, null);
    expect(f.runtimes.automatedLaunch(randomUUID(), spawned)).toBe('huddle_spawn');
  }));

function link(
  f: Fixture,
  sessionId: string,
  kind: 'move' | 'adopted',
  callerSessionId: string | null,
): void {
  f.db
    .prepare(
      `INSERT INTO peer_links (session_id, profile_id, caller_session_id, root_session_id, depth,
      kind, pattern, access, lifetime, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'read', 'caller', ?)`,
    )
    .run(
      sessionId,
      f.profile.id,
      callerSessionId,
      f.session.id,
      callerSessionId === null ? 0 : 1,
      kind,
      kind,
      new Date().toISOString(),
    );
}

it("names a continuation of a peer's chat 'peer', never the owner's own continued or adopted chat", () =>
  withFixture((f) => {
    // A continuation of a chat a peer started has a caller: it is a peer chat.
    const movedChild = placement(f);
    link(f, movedChild, 'move', f.session.id);
    expect(automated(f, launch(f, movedChild))).toBe('peer');
    // The owner's root chat handed over: no caller, still the owner's chat.
    const movedRoot = placement(f);
    link(f, movedRoot, 'move', null);
    expect(automated(f, launch(f, movedRoot))).toBeNull();
    expect(f.runtimes.automatedLaunch(randomUUID(), movedRoot)).toBeNull();
    // A chat the owner started and a caller later adopted stays the owner's.
    const adopted = placement(f);
    link(f, adopted, 'adopted', f.session.id);
    expect(automated(f, launch(f, adopted))).toBeNull();
    expect(f.runtimes.automatedLaunch(randomUUID(), adopted)).toBeNull();
  }));
