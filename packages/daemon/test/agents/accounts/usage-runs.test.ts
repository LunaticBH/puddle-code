import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConversationRuns } from '../../../src/agents/accounts/usage-runs.js';
import { openDatabase, type Db } from '../../../src/db/db.js';
import { AccountStore } from '../../../src/db/stores/accounts.js';
import { ConversationStore } from '../../../src/db/stores/conversations.js';
import { ProfileStore } from '../../../src/db/stores/profiles.js';
import { ProjectStore } from '../../../src/db/stores/projects.js';
import { RepoStore } from '../../../src/db/stores/repos.js';
import { SessionStore } from '../../../src/db/stores/sessions.js';

/**
 * The evidence for usage attribution (K18): every runtime owner of a profile's
 * agent that held a conversation, with its account and life, read from the
 * runtime bindings and their segments in pages, yielding between them.
 */

const hostTmp = (...names: string[]) =>
  process.platform === 'win32' ? join('C:\\tmp', ...names) : `/tmp/${names.join('/')}`;
const AGENT = 'claude-code';

const databases: Db[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function fixture() {
  const db = openDatabase(':memory:');
  databases.push(db);
  const profiles = new ProfileStore(db);
  const accounts = new AccountStore(db);
  const sessions = new SessionStore(db);
  const conversations = new ConversationStore(db);
  const profile = profiles.create({ name: 'usage-runs', branch_prefix: '' });
  const other = profiles.create({ name: 'usage-runs-other', branch_prefix: '' });
  const account = (profileId: string, label: string) =>
    accounts.create({
      profile_id: profileId,
      agent_type: AGENT,
      label,
      config_dir: hostTmp('accounts', label),
      skip_permissions_default: false,
    }).id;
  const a = account(profile.id, 'a');
  const b = account(profile.id, 'b');
  const elsewhere = account(other.id, 'c');
  const repo = new RepoStore(db).create({
    path: hostTmp('usage-runs-repo'),
    default_base_branch: 'main',
    onboarding_notes: null,
    fetch_enabled: false,
  });
  const projects = new ProjectStore(db);
  const project = projects.create({ profile_id: profile.id, repo_id: repo.id, name: 'p' });
  const otherProject = projects.create({ profile_id: other.id, repo_id: repo.id, name: 'q' });
  const worktree = hostTmp('usage-runs-worktree');

  const conversation = (ref: string, profileId = profile.id) =>
    conversations.upsert(profileId, AGENT, null, { ref, cwd: worktree }).id;
  const placement = (
    accountId: number | null,
    conversationId: number | null,
    projectId = project.id,
  ) =>
    sessions.create({
      id: randomUUID(),
      project_id: projectId,
      account_id: accountId,
      conversation_id: conversationId,
      worktree_path: worktree,
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      kind: accountId === null ? 'terminal' : 'agent',
      agent_type: accountId === null ? null : AGENT,
      title: null,
      skip_permissions: false,
    }).id;
  /** A runtime owner launched for `sessionId`, then holding each later placement in turn. */
  const runtime = (
    accountId: number | null,
    created: string,
    ended: string | null,
    placements: string[],
    options: { profileId?: string; projectId?: string; conversationId?: number | null } = {},
  ) => {
    const id = randomUUID();
    db.prepare(
      `INSERT INTO runtime_bindings (runtime_id, incarnation, launch_id, launch_fingerprint,
        profile_id, project_id, launch_session_id, active_session_id, account_id, agent_type,
        canonical_worktree_path, conversation_id, build, protocol_major, protocol_minor,
        release_path, state, created_at, ended_at)
      VALUES (?, ?, ?, 'f', ?, ?, ?, ?, ?, ?, ?, ?, 'test', 1, 3, ?, ?, ?, ?)`,
    ).run(
      id,
      randomUUID(),
      randomUUID(),
      options.profileId ?? profile.id,
      options.projectId ?? project.id,
      placements[0],
      placements.at(-1),
      accountId,
      accountId === null ? null : AGENT,
      worktree,
      options.conversationId ?? null,
      hostTmp('release'),
      ended === null ? 'running' : 'exited',
      created,
      ended,
    );
    placements.forEach((sessionId, index) =>
      db
        .prepare(
          `INSERT INTO runtime_segments (runtime_id, segment_id, session_id, start_cursor, end_cursor)
          VALUES (?, ?, ?, ?, ?)`,
        )
        .run(id, randomUUID(), sessionId, index * 10, index * 10 + 9),
    );
    return id;
  };
  return {
    db,
    sessions,
    profile,
    other,
    a,
    b,
    elsewhere,
    otherProject,
    conversation,
    placement,
    runtime,
  };
}

const at = (iso: string) => Date.parse(iso);

describe('conversation runs (K18)', () => {
  it('lists the runtime owners that held each conversation, with their account and life', async () => {
    const f = fixture();
    const moved = '11111111-1111-4111-8111-111111111111';
    const cleared = '22222222-2222-4222-8222-222222222222';
    const fresh = '33333333-3333-4333-8333-333333333333';
    const p1 = f.placement(f.a, f.conversation(moved));
    // Moved a to b: the owner on a ended, then one on b started in the same placement.
    f.runtime(f.a, '2026-12-11T20:00:00.000Z', '2026-12-11T20:02:00.000Z', [p1]);
    // b's owner cleared into a new conversation, which it then held.
    const p2 = f.placement(f.b, f.conversation(cleared));
    f.runtime(f.b, '2026-12-11T20:03:00.000Z', null, [p1, p2]);
    // A placement alias holds no conversation itself: its canonical row's counts.
    const alias = f.placement(f.a, null);
    f.db.prepare('UPDATE sessions SET placement_alias_of = ? WHERE id = ?').run(p1, alias);
    f.runtime(f.a, '2026-12-11T21:00:00.000Z', '2026-12-11T21:01:00.000Z', [alias]);
    // A new session's placement before its ref is known: the binding names the conversation.
    const p3 = f.placement(f.a, null);
    f.runtime(f.a, '2026-12-11T22:00:00.000Z', null, [p3], {
      conversationId: f.conversation(fresh),
    });
    // Not counted: a terminal's owner, an owner with no conversation, another profile's.
    f.runtime(null, '2026-12-11T20:00:00.000Z', null, [f.placement(null, null)]);
    f.runtime(f.a, '2026-12-11T20:00:00.000Z', null, [f.placement(f.a, null)]);
    const elsewhere = f.placement(
      f.elsewhere,
      f.conversation(moved, f.other.id),
      f.otherProject.id,
    );
    f.runtime(f.elsewhere, '2026-12-11T20:00:00.000Z', null, [elsewhere], {
      profileId: f.other.id,
      projectId: f.otherProject.id,
    });

    const runs = await loadConversationRuns(f.sessions, f.profile.id, AGENT);
    const sorted = (ref: string) => [...(runs.get(ref) ?? [])].sort((x, y) => x.from - y.from);
    expect(sorted(moved)).toEqual([
      { account: f.a, from: at('2026-12-11T20:00:00.000Z'), until: at('2026-12-11T20:02:00.000Z') },
      { account: f.b, from: at('2026-12-11T20:03:00.000Z'), until: null },
      { account: f.a, from: at('2026-12-11T21:00:00.000Z'), until: at('2026-12-11T21:01:00.000Z') },
    ]);
    expect(sorted(cleared)).toEqual([
      { account: f.b, from: at('2026-12-11T20:03:00.000Z'), until: null },
    ]);
    expect(sorted(fresh)).toEqual([
      { account: f.a, from: at('2026-12-11T22:00:00.000Z'), until: null },
    ]);
    expect([...runs.keys()].sort()).toEqual([moved, cleared, fresh].sort());
  });

  it('reads in pages and yields to the event loop between them', async () => {
    const f = fixture();
    const ref = '44444444-4444-4444-8444-444444444444';
    const placement = f.placement(f.a, f.conversation(ref));
    for (let index = 0; index < 7; index++) {
      const minute = String(index).padStart(2, '0');
      f.runtime(
        index % 2 ? f.b : f.a,
        `2026-12-11T20:${minute}:00.000Z`,
        `2026-12-11T20:${minute}:30.000Z`,
        [placement],
      );
    }
    // An immediate queued before the read runs only once the reader gives way.
    let yielded = false;
    setImmediate(() => (yielded = true));
    const pages: Array<{ rows: number; yielded: boolean }> = [];
    const source = {
      conversationRunsPage: (
        ...args: Parameters<SessionStore['conversationRunsPage']>
      ): ReturnType<SessionStore['conversationRunsPage']> => {
        const page = f.sessions.conversationRunsPage(...args);
        pages.push({ rows: page.rows.length, yielded });
        return page;
      },
    };
    const runs = await loadConversationRuns(source, f.profile.id, AGENT, 3);
    expect(pages).toEqual([
      { rows: 3, yielded: false },
      { rows: 3, yielded: true },
      { rows: 1, yielded: true },
    ]);
    expect(runs.get(ref)).toHaveLength(7);
  });

  it('keeps a run whose times cannot be read as holding the conversation throughout', async () => {
    const f = fixture();
    const ref = '55555555-5555-4555-8555-555555555555';
    const placement = f.placement(f.a, f.conversation(ref));
    f.runtime(f.a, 'not a time', 'not a time either', [placement]);
    const runs = await loadConversationRuns(f.sessions, f.profile.id, AGENT);
    expect(runs.get(ref)).toEqual([{ account: f.a, from: -Infinity, until: null }]);
  });
});
