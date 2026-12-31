import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { digest } from '@puddle/shared/node';
import { openDatabase, type Db } from '../../src/db/db.js';
import { AccountStore } from '../../src/db/stores/accounts.js';
import { ProfileStore } from '../../src/db/stores/profiles.js';
import { ProjectStore } from '../../src/db/stores/projects.js';
import { RepoStore } from '../../src/db/stores/repos.js';
import { SessionStore } from '../../src/db/stores/sessions.js';
import { PeerLinkStore, type PeerLink } from '../../src/db/stores/peer-links.js';
import { peerCreationCaller, type PeerCreationIntent } from '../../src/peers/creation-caller.js';
import { writeHistoricalDatabase } from '../helpers/db/historical.js';
import { DATABASE_SCHEMA_VERSION } from '../../src/db/migrations/index.js';

/**
 * The provenance store (peer agents X8): a `peer_links` row per chat a peer
 * started or continued, written in the session insert transaction, whose
 * root and depth never change and which no run table can delete.
 */
const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date('2026-12-21T12:00:00.000Z');

const fixtures: Array<{ home: string; db: Db }> = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    if (f.db.open) f.db.close();
    rmSync(f.home, { recursive: true, force: true });
  }
});

function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'puddle-peer-links-')));
  const db = openDatabase(join(home, 'db.sqlite'));
  fixtures.push({ home, db });
  const profiles = new ProfileStore(db);
  const repo = new RepoStore(db).create({
    path: home,
    default_base_branch: 'main',
    onboarding_notes: null,
    fetch_enabled: false,
  });
  const space = (name: string) => {
    const profile = profiles.create({ name, branch_prefix: '' });
    const project = new ProjectStore(db).create({
      profile_id: profile.id,
      repo_id: repo.id,
      name,
    });
    const account = new AccountStore(db).create({
      profile_id: profile.id,
      agent_type: 'runtime-test',
      label: name,
      config_dir: join(home, name),
      skip_permissions_default: false,
    });
    return { profile, project, account };
  };
  const main = space('main');
  const other = space('other');
  const sessions = new SessionStore(db);
  const links = new PeerLinkStore(db);
  const row = (where = main, id: string = randomUUID()) => ({
    id,
    project_id: where.project.id,
    account_id: where.account.id,
    // Each placement has its own canonical worktree.
    worktree_path: join(home, 'worktrees', id),
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    kind: 'agent' as const,
    agent_type: 'runtime-test',
    title: null,
    skip_permissions: false,
  });
  /** An ordinary chat, as the owner creates one: no row. */
  const chat = (where = main) => sessions.create(row(where)).id;
  let clock = T0;
  const intent = (over: Partial<PeerCreationIntent> & Pick<PeerCreationIntent, 'kind'>) => {
    const requestId = randomUUID();
    return {
      profileId: main.profile.id,
      pattern: 'delegate',
      access: 'read',
      lifetime: 'caller',
      requestId,
      intentDigest: digest(requestId),
      ...over,
    } as PeerCreationIntent;
  };
  /** A chat created through the peer creation caller, as X12 and X16 will. */
  const peer = (input: PeerCreationIntent, where = main) =>
    sessions.create(row(where), undefined, peerCreationCaller(links, input, { now: () => clock }))
      .id;
  const child = (callerSessionId: string, over: Partial<PeerCreationIntent> = {}) =>
    peer(intent({ kind: 'child', callerSessionId, ...over } as PeerCreationIntent));
  const move = (sourceSessionId: string, over: Partial<PeerCreationIntent> = {}) =>
    peer(intent({ kind: 'move', sourceSessionId, ...over } as PeerCreationIntent));
  const count = (table: string) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  return {
    home,
    db,
    main,
    other,
    sessions,
    links,
    row,
    chat,
    intent,
    peer,
    child,
    move,
    count,
    setClock: (at: Date) => {
      clock = at;
    },
  };
}

it('commits the row with the session, in one transaction', () => {
  const f = fixture();
  const caller = f.chat();
  const input = f.intent({ kind: 'child', callerSessionId: caller, pattern: 'review' });
  const id = f.peer(input);
  expect(f.sessions.get(id).id).toBe(id);
  expect(f.links.get(id)).toEqual<PeerLink>({
    session_id: id,
    profile_id: f.main.profile.id,
    caller_session_id: caller,
    root_session_id: caller,
    depth: 1,
    kind: 'child',
    pattern: 'review',
    access: 'read',
    lifetime: 'caller',
    request_id: input.requestId,
    intent_digest: input.intentDigest,
    created_at: T0.toISOString(),
    stop_requested_at: null,
    stop_attempted: false,
    owner_took_over_at: null,
    report: null,
    report_at: null,
  });
  expect(f.links.byRequest(caller, input.requestId)?.session_id).toBe(id);
  expect(f.links.byRequest(caller, randomUUID())).toBeNull();
  expect(f.links.byRequest(f.chat(), input.requestId)).toBeNull();
});

it('leaves neither the session nor the row when the record or the insert fails', () => {
  const f = fixture();
  const caller = f.chat();
  const sessionsBefore = f.count('sessions');
  const refused = (input: PeerCreationIntent, options: { check?: () => void } = {}) => {
    const id = randomUUID();
    expect(() =>
      f.sessions.create(f.row(f.main, id), undefined, peerCreationCaller(f.links, input, options)),
    ).toThrow();
    expect(() => f.sessions.get(id)).toThrow();
    expect(f.links.get(id)).toBeNull();
  };
  // A caller in another profile, an unknown caller and an unknown source.
  refused(f.intent({ kind: 'child', callerSessionId: f.chat(f.other) }));
  refused(f.intent({ kind: 'child', callerSessionId: randomUUID() }));
  refused(f.intent({ kind: 'move', sourceSessionId: randomUUID() }));
  // The intent names another profile than the chat's.
  refused(f.intent({ kind: 'child', callerSessionId: caller, profileId: f.other.profile.id }));
  // A request id the caller already used.
  const first = f.intent({ kind: 'child', callerSessionId: caller });
  f.peer(first);
  refused({ ...first, intentDigest: digest('another body') });
  // The caller's own check refuses at record time.
  refused(f.intent({ kind: 'child', callerSessionId: caller }), {
    check: () => {
      throw new Error('grant changed');
    },
  });
  // A failed session insert (an id already taken) writes no row either.
  const taken = f.chat();
  expect(() =>
    f.sessions.create(
      f.row(f.main, taken),
      undefined,
      peerCreationCaller(f.links, f.intent({ kind: 'child', callerSessionId: caller })),
    ),
  ).toThrow();
  expect(f.links.get(taken)).toBeNull();
  expect(f.count('sessions')).toBe(sessionsBefore + 3);
  expect(f.count('peer_links')).toBe(1);
});

it('refuses an intent digest that is not 64 hex and a chat that would be its own caller', () => {
  const f = fixture();
  const caller = f.chat();
  expect(() =>
    peerCreationCaller(f.links, {
      ...f.intent({ kind: 'child', callerSessionId: caller }),
      intentDigest: 'nope',
    }),
  ).toThrow();
  const id = randomUUID();
  expect(() =>
    f.sessions.create(
      f.row(f.main, id),
      undefined,
      peerCreationCaller(f.links, f.intent({ kind: 'child', callerSessionId: id })),
    ),
  ).toThrow();
  expect(f.links.get(id)).toBeNull();
});

it("sets depth to the caller's plus one and keeps the caller's root", () => {
  const f = fixture();
  const root = f.chat();
  const one = f.child(root);
  const two = f.child(one, { pattern: 'consult', lifetime: 'one_shot', access: 'write' });
  expect(f.links.position(root)).toEqual({ root_session_id: root, depth: 0 });
  expect(f.links.get(one)).toMatchObject({
    caller_session_id: root,
    root_session_id: root,
    depth: 1,
  });
  expect(f.links.get(two)).toMatchObject({
    caller_session_id: one,
    root_session_id: root,
    depth: 2,
    pattern: 'consult',
    lifetime: 'one_shot',
    access: 'write',
  });
  expect(f.links.position(two)).toEqual({ root_session_id: root, depth: 2 });
});

it("copies the source's caller, depth and root into a continuation", () => {
  const f = fixture();
  const root = f.chat();
  const one = f.child(root);
  const two = f.child(one);
  const movedTwo = f.move(two, { access: 'write', lifetime: 'independent' });
  expect(f.links.get(movedTwo)).toMatchObject({
    kind: 'move',
    pattern: 'move',
    caller_session_id: one,
    root_session_id: root,
    depth: 2,
    access: 'write',
    lifetime: 'independent',
  });
  // A depth-0 continuation keeps the old root and is never a new root.
  const movedRoot = f.move(root);
  expect(f.links.get(movedRoot)).toMatchObject({
    kind: 'move',
    caller_session_id: null,
    root_session_id: root,
    depth: 0,
  });
  expect(f.links.position(movedRoot)).toEqual({ root_session_id: root, depth: 0 });
  // Its children count against the original root, and so does a move of a move.
  const grand = f.child(movedRoot);
  expect(f.links.get(grand)).toMatchObject({
    caller_session_id: movedRoot,
    root_session_id: root,
    depth: 1,
  });
  expect(f.links.get(f.move(movedRoot))).toMatchObject({ root_session_id: root, depth: 0 });
});

it('keeps no request id on a continuation, so it never meets a request of its source caller', () => {
  const f = fixture();
  const parent = f.chat();
  const first = f.child(parent);
  const second = f.child(parent);
  // Two siblings hand themselves over with the same request id: both rows are written.
  const movedFirst = f.move(first, { requestId: 'move-1' });
  const movedSecond = f.move(second, { requestId: 'move-1' });
  for (const id of [movedFirst, movedSecond])
    expect(f.links.get(id)).toMatchObject({
      kind: 'move',
      caller_session_id: parent,
      request_id: null,
    });
  // The parent's start with an id a child used for a move is its own, never that move.
  const started = f.child(parent, { requestId: 'move-1' });
  expect(f.links.byRequest(parent, 'move-1')?.session_id).toBe(started);
  // And a move with an id the parent already used for a start is not refused.
  const reused = f.move(started, { requestId: 'move-1' });
  expect(f.links.get(reused)).toMatchObject({ caller_session_id: parent, request_id: null });
  expect(f.links.byRequest(parent, 'move-1')?.session_id).toBe(started);
  // A root's continuation has no caller and no request id either.
  expect(f.links.get(f.move(parent, { requestId: 'move-1' }))).toMatchObject({
    caller_session_id: null,
    request_id: null,
  });
});

it('treats a chat with no row as its own root at depth 0', () => {
  const f = fixture();
  const chat = f.chat();
  expect(f.links.get(chat)).toBeNull();
  expect(f.links.position(chat)).toEqual({ root_session_id: chat, depth: 0 });
  expect(f.links.position(randomUUID())).toBeNull();
});

it('counts starts and moves of the last 24 hours only, keyed on the root', () => {
  const f = fixture();
  const root = f.chat();
  const otherRoot = f.chat();
  const at = (ms: number) => f.setClock(new Date(T0.getTime() + ms));
  at(-DAY); // exactly 24 hours before T0: outside the window
  f.child(root);
  at(-DAY + 1);
  const one = f.child(root);
  f.child(otherRoot);
  at(-1000);
  const moved = f.move(root);
  f.child(one); // depth 2, same root
  f.child(moved); // a continuation's child, same root
  f.move(moved);
  at(0);
  expect(f.links.startsInLastDay(root, T0)).toBe(5);
  expect(f.links.movesInLastDay(root, T0)).toBe(2);
  expect(f.links.startsInLastDay(otherRoot, T0)).toBe(1);
  expect(f.links.movesInLastDay(otherRoot, T0)).toBe(0);
  // Keyed on the stored root, never on the caller: a child's own id counts nothing.
  expect(f.links.startsInLastDay(one, T0)).toBe(0);
  expect(f.links.startsInLastDay(moved, T0)).toBe(0);
  // A day later only the rows of the last 24 hours remain.
  expect(f.links.startsInLastDay(root, new Date(T0.getTime() + DAY - 1001))).toBe(4);
  expect(f.links.startsInLastDay(root, new Date(T0.getTime() + DAY))).toBe(0);
  // The read uses the root index.
  const plan = f.db
    .prepare(
      `EXPLAIN QUERY PLAN SELECT COUNT(*) FROM peer_links
       WHERE root_session_id = ? AND created_at > ? AND kind IN ('child', 'move')`,
    )
    .all('x', 'y') as Array<{ detail: string }>;
  expect(plan.map((p) => p.detail).join(' ')).toContain('peer_links_root');
});

it('counts live children per caller and live peer chats per profile, in that profile only', () => {
  const f = fixture();
  const root = f.chat();
  const a = f.child(root);
  const b = f.child(root);
  const ended = f.child(root);
  f.sessions.setStatus(ended, 'exited');
  f.child(a);
  f.move(b);
  // A row of another profile naming this caller, which the store's own insert refuses.
  const stray = f.chat(f.other);
  f.db
    .prepare(
      `INSERT INTO peer_links (session_id, profile_id, caller_session_id, root_session_id,
      depth, kind, pattern, access, lifetime, created_at)
      VALUES (?, ?, ?, ?, 1, 'child', 'delegate', 'read', 'caller', ?)`,
    )
    .run(stray, f.other.profile.id, root, root, T0.toISOString());
  // a, b and b's continuation (which keeps b's caller), not the ended one.
  expect(f.links.liveChildren(root, f.main.profile.id)).toBe(3);
  expect(f.links.liveChildren(a, f.main.profile.id)).toBe(1);
  expect(f.links.liveChildren(root, f.other.profile.id)).toBe(1);
  // a, b, a's child and b's continuation.
  expect(f.links.liveInProfile(f.main.profile.id)).toBe(4);
  expect(f.links.liveInProfile(f.other.profile.id)).toBe(1);
});

it('has no foreign key or cascade from any run, spawn or runtime table', () => {
  const f = fixture();
  expect(
    (
      f.db.pragma('foreign_key_list(peer_links)') as Array<{
        table: string;
        from: string;
        to: string;
        on_delete: string;
      }>
    ).map(({ table, from, to, on_delete }) => ({ table, from, to, on_delete })),
  ).toEqual([{ table: 'sessions', from: 'session_id', to: 'id', on_delete: 'CASCADE' }]);
  // And nothing points at peer_links, so no other delete reaches it.
  const tables = f.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>;
  for (const { name } of tables)
    for (const fk of f.db.pragma(`foreign_key_list("${name}")`) as Array<{ table: string }>)
      expect(fk.table).not.toBe('peer_links');
  // No trigger of another table writes to it.
  const triggers = f.db
    .prepare("SELECT tbl_name, sql FROM sqlite_master WHERE type = 'trigger'")
    .all() as Array<{ tbl_name: string; sql: string }>;
  for (const t of triggers)
    if (t.tbl_name !== 'peer_links') expect(t.sql).not.toContain('peer_links');
});

it('keeps the row when every run, spawn and runtime row goes, and drops it only with its session', () => {
  const f = fixture();
  const caller = f.chat();
  const id = f.child(caller);
  const now = T0.toISOString();
  f.db
    .prepare(
      `INSERT INTO puddlang_runs (id, profile_id, source_hash, submission, status, created_at, updated_at)
      VALUES ('run', ?, ?, '{}', 'running', ?, ?)`,
    )
    .run(f.main.profile.id, 'a'.repeat(64), now, now);
  f.db
    .prepare(
      `INSERT INTO puddlang_runtime_spawns (run_id, operation_id, session_id) VALUES ('run', 1, ?)`,
    )
    .run(id);
  f.db.prepare('DELETE FROM puddlang_runtime_spawns').run();
  f.db.prepare('DELETE FROM puddlang_runs').run();
  expect(f.links.get(id)).not.toBeNull();
  // Account removal deletes archived sessions: their rows go with them.
  f.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  expect(f.links.get(id)).toBeNull();
  expect(f.db.pragma('foreign_key_check')).toEqual([]);
});

it('never changes the root, depth, kind, profile, placement or time of a row', () => {
  const f = fixture();
  const root = f.chat();
  const id = f.child(root);
  for (const set of [
    `root_session_id = '${f.chat()}'`,
    'depth = 2',
    "kind = 'adopted'",
    `profile_id = '${f.other.profile.id}'`,
    `created_at = '${new Date(0).toISOString()}'`,
  ])
    expect(() => f.db.prepare(`UPDATE peer_links SET ${set} WHERE session_id = ?`).run(id)).toThrow(
      /immutable/,
    );
  // Later packages may record a stop, a takeover or a report.
  f.db
    .prepare(
      'UPDATE peer_links SET stop_requested_at = ?, stop_attempted = 1, report = ? WHERE session_id = ?',
    )
    .run(T0.toISOString(), 'note', id);
  expect(f.links.get(id)).toMatchObject({ root_session_id: root, depth: 1, stop_attempted: true });
});

it('binds only a runtime of the recorded placement and profile', () => {
  const f = fixture();
  const caller = f.chat();
  const creation = peerCreationCaller(
    f.links,
    f.intent({ kind: 'child', callerSessionId: caller }),
  );
  const id = f.sessions.create(f.row(), undefined, creation).id;
  const identity = {
    runtime_id: randomUUID(),
    incarnation: randomUUID(),
    launch_id: randomUUID(),
    profile_id: f.main.profile.id,
    project_id: f.main.project.id,
    session_id: id,
    canonical_worktree_path: f.home,
  };
  expect(() => creation.bind(identity)).not.toThrow();
  expect(() => creation.bind({ ...identity, session_id: caller })).toThrow();
  expect(() => creation.bind({ ...identity, profile_id: f.other.profile.id })).toThrow();
  expect(creation.identity).toMatch(/^[a-f0-9]{64}$/);
});

it('dispatches only the exact runtime it bound, after the authority recheck', () => {
  const f = fixture();
  const caller = f.chat();
  let allowed = true;
  const creation = peerCreationCaller(
    f.links,
    f.intent({ kind: 'child', callerSessionId: caller }),
    {
      check: () => {
        if (!allowed) throw new Error('revoked');
      },
    },
  );
  const id = f.sessions.create(f.row(), undefined, creation).id;
  const identity = {
    runtime_id: randomUUID(),
    incarnation: randomUUID(),
    launch_id: randomUUID(),
    profile_id: f.main.profile.id,
    project_id: f.main.project.id,
    session_id: id,
    canonical_worktree_path: f.home,
  };
  // Nothing bound yet: no dispatch.
  expect(() => creation.checkDispatch(identity)).toThrow(/changed before dispatch/);
  creation.bind(identity);
  expect(() => creation.checkDispatch(identity)).not.toThrow();
  expect(() => creation.checkDispatch({ ...identity, launch_id: randomUUID() })).toThrow();
  expect(() => creation.checkDispatch({ ...identity, incarnation: randomUUID() })).toThrow();
  expect(() => creation.checkDispatch({ ...identity, runtime_id: randomUUID() })).toThrow();
  expect(() => creation.checkDispatch({ ...identity, session_id: caller })).toThrow();
  allowed = false;
  expect(() => creation.checkDispatch(identity)).toThrow('revoked');
});

it('migrates a schema-60 database to an empty table', () => {
  const f = fixture();
  const file = join(f.home, 'old.sqlite');
  f.chat();
  writeHistoricalDatabase(f.db, file, 60);
  const db = openDatabase(file);
  try {
    expect(db.pragma('user_version', { simple: true })).toBe(DATABASE_SCHEMA_VERSION);
    expect(new PeerLinkStore(db).startsInLastDay(randomUUID(), T0)).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM peer_links').get()).toEqual({ n: 0 });
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});
