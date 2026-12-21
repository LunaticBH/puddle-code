import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HUDDLE_RUNTIME_CAPABILITIES,
  RUNTIME_PROTOCOL_VERSION,
  huddleRunsSchema,
} from '@puddle/shared';
import { HuddlePlacements } from '../../../src/db/stores/huddle/placements.js';
import { ProjectStore } from '../../../src/db/stores/projects.js';
import { HuddleExecutionService } from '../../../src/huddle/execution/service.js';
import { huddleExecutionRoutes } from '../../../src/http/routes/execution/huddle/execution.js';
import { ApiError } from '../../../src/http/errors.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';

/**
 * The latest run read (artifacts and schedules A11): a schedule row finds the
 * newest chat its huddle spawned from the host's spawn mappings alone, with no
 * owner, no history paging and no ledger copy.
 */
type Fixture = ReturnType<typeof runtimeDatabase>;
const open: Fixture[] = [];
afterEach(async () => {
  for (const f of open.splice(0)) {
    await f.reconciler.close();
    f.db.close();
  }
});

/** Any use of the owner controls or the definitions would mean an owner or source read. */
const forbidden = (name: string) =>
  new Proxy(
    {},
    {
      get(_target, property) {
        if (property === 'then') return undefined;
        throw new Error(`The runs read used ${name}.${String(property)}`);
      },
    },
  );

function setup() {
  const f = runtimeDatabase('interactive');
  open.push(f);
  const placements = new HuddlePlacements(f.db);
  const huddle = (title: string) =>
    placements.open({
      projectId: f.project.id,
      worktree: f.home,
      huddleId: randomBytes(16).toString('hex'),
      branch: 'main',
      title,
    }).session;
  const schedule = huddle('Schedule');
  // The service's home is where retained reads would copy a ledger. It never exists here.
  const home = join(f.home, 'no-ledger-reads');
  const service = new HuddleExecutionService({
    home,
    profiles: f.profiles,
    projects: new ProjectStore(f.db),
    sessions: f.sessions,
    runtimes: f.runtimes,
    accounts: forbidden('accounts'),
    definitions: forbidden('definitions'),
    controls: forbidden('controls'),
  } as unknown as ConstructorParameters<typeof HuddleExecutionService>[0]);
  let valid = true;
  let remote: string | undefined;
  const app = new Hono();
  app.onError((error, c) => {
    if (error instanceof ApiError)
      return c.json({ error: { code: error.code, message: error.message } }, error.status as 400);
    return c.json({ error: { code: 'internal', message: String(error) } }, 500);
  });
  app.use('*', async (c, next) => {
    c.set('authorityValid', () => valid);
    c.set('remoteProfile', remote);
    await next();
  });
  app.route('/api/huddle', huddleExecutionRoutes(service));
  let requests = 0;
  const runs = async (profile = f.profile.id, sid = schedule.id) => {
    requests++;
    const response = await app.request(`/api/huddle/${profile}/sessions/${sid}/runs`);
    return { status: response.status, body: await response.json() };
  };

  /** One huddle owner of `placement`, as Start prepares one. */
  const owner = (placement: { id: string; huddle_id: string | null }) => {
    const identity = {
      ...f.launch.identity,
      runtime_id: randomUUID(),
      incarnation: randomUUID(),
      launch_id: randomUUID(),
      session_id: placement.id,
    };
    return f.runtimes.prepare({
      identity,
      build: 'runtime-test',
      protocol: RUNTIME_PROTOCOL_VERSION,
      releasePath: f.directory,
      huddle: { id: placement.huddle_id!, capabilities: HUDDLE_RUNTIME_CAPABILITIES },
    }).runtime_id;
  };
  const end = (runtimeId: string) => f.runtimes.finish(runtimeId, 'exited', () => {});

  /** A chat in the project created at `at`, as session creation makes one. */
  const chat = (at: string) => {
    const id = f.sessions.create({
      id: randomUUID(),
      project_id: f.project.id,
      account_id: f.account!.id,
      worktree_path: f.home,
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      branch_owned: false,
      kind: 'agent',
      agent_type: 'runtime-test',
      agent_mode: 'interactive',
      title: null,
      skip_permissions: false,
    }).id;
    f.db.prepare('UPDATE sessions SET created_at = ? WHERE id = ?').run(at, id);
    return id;
  };

  /** One execution that spawned one chat, as the host spawn store records it. */
  const spawn = (ownerRuntimeId: string, at: string) => {
    const sessionId = chat(at);
    f.db
      .prepare(
        `INSERT INTO huddle_runtime_spawns
        (owner_runtime_id, operation_id, execution_id, invocation_id, intent, session_id, runtime_id)
        VALUES (?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(ownerRuntimeId, randomUUID(), randomUUID(), randomUUID(), '{}', sessionId);
    return sessionId;
  };
  const archive = (sessionId: string) =>
    f.db.prepare("UPDATE sessions SET status = 'archived' WHERE id = ?").run(sessionId);

  return {
    f,
    schedule,
    huddle,
    home,
    runs,
    owner,
    end,
    chat,
    spawn,
    archive,
    requests: () => requests,
    revoke: () => {
      valid = false;
    },
    remote: () => {
      remote = f.profile.id;
    },
  };
}

const at = (second: number) => new Date(Date.UTC(2026, 11, 13, 8, 0, second)).toISOString();

describe('GET /api/huddle/:profile/sessions/:sid/runs', () => {
  it('returns the latest run of 300 executions across two owners in one request', async () => {
    const t = setup();
    const first = t.owner(t.schedule);
    // Pause is Stop, so the first owner ended before Resume started the second.
    t.end(first);
    const second = t.owner(t.schedule);
    const chats: string[] = [];
    // Chat creation times interleave between the owners, so the order is the chats', not the owners'.
    for (let index = 0; index < 300; index++)
      chats.push(t.spawn(index % 2 === 0 ? first : second, at(index)));
    // Newer chats that are not this schedule's runs: another huddle's run and an ordinary chat.
    const other = t.huddle('Other');
    t.spawn(t.owner(other), at(400));
    t.chat(at(500));

    const prepare = vi.spyOn(t.f.db, 'prepare');
    const reply = await t.runs();
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(huddleRunsSchema.parse(reply.body)).toEqual({ latest: { session_id: chats[299] } });
    expect(t.requests()).toBe(1);
    // No ledger copy and no runtime directory: the service's home was never created.
    expect(existsSync(t.home)).toBe(false);

    // One statement joins the spawn mappings to their owners, and it uses indexes only.
    // (The placement's session reads also name the mappings, in the limit projection.)
    const statements = prepare.mock.calls
      .map(([sql]) => sql)
      .filter((sql) => sql.includes('huddle_runtime_spawns') && sql.includes('launch_session_id'));
    prepare.mockRestore();
    expect(statements).toHaveLength(1);
    const plan = (
      t.f.db
        .prepare(`EXPLAIN QUERY PLAN ${statements[0]}`)
        .all(t.schedule.id, t.f.project.id) as Array<{ detail: string }>
    ).map((row) => row.detail);
    // Every table is reached by a key or an index search, never by a full scan.
    expect(
      plan.filter((detail) => detail.startsWith('SCAN ')),
      plan.join('\n'),
    ).toEqual([]);
  });

  it('skips an archived latest chat, answers for a stopped or archived huddle and answers null when no run remains', async () => {
    const t = setup();
    expect((await t.runs()).body).toEqual({ latest: null });
    const first = t.owner(t.schedule);
    t.end(first);
    const second = t.owner(t.schedule);
    const older = t.spawn(first, at(1));
    const newest = t.spawn(second, at(2));
    expect((await t.runs()).body).toEqual({ latest: { session_id: newest } });
    t.archive(newest);
    expect((await t.runs()).body).toEqual({ latest: { session_id: older } });
    // A paused schedule is a stopped huddle, and an archived one keeps its link too:
    // the read answers with both owners ended and the huddle and its project archived.
    t.end(second);
    t.archive(t.schedule.id);
    new ProjectStore(t.f.db).setArchived(t.f.project.id, true);
    const kept = await t.runs();
    expect(kept.status, JSON.stringify(kept.body)).toBe(200);
    expect(kept.body).toEqual({ latest: { session_id: older } });
    t.archive(older);
    expect((await t.runs()).body).toEqual({ latest: null });
  });

  it('refuses another profile, a remote lease and an expired authority', async () => {
    const t = setup();
    t.spawn(t.owner(t.schedule), at(1));
    const stranger = t.f.profiles.create({ name: 'other', branch_prefix: '' });
    const foreign = await t.runs(stranger.id);
    expect(foreign.status).toBe(403);
    expect(foreign.body.error.code).toBe('profile_scope');
    // An ordinary chat is not a huddle.
    const plain = await t.runs(t.f.profile.id, t.f.session.id);
    expect(plain.status).toBe(400);
    expect(plain.body.error.code).toBe('not_huddle');
    t.revoke();
    expect((await t.runs()).status).toBe(401);
    t.remote();
    const remote = await t.runs();
    expect(remote.status).toBe(403);
    expect(remote.body.error.code).toBe('profile_scope');
  });
});
