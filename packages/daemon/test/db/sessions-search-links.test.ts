/**
 * The placements a past-chat search links and the conversations a project
 * narrows it to (memory and history M9a), on an in-memory database.
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { openDatabase, type Db } from '../../src/db/db.js';
import { ConversationStore } from '../../src/db/stores/conversations.js';
import { ProfileStore } from '../../src/db/stores/profiles.js';
import { ProjectStore } from '../../src/db/stores/projects.js';
import { RepoStore } from '../../src/db/stores/repos.js';
import { SessionStore } from '../../src/db/stores/sessions.js';

const hostTmp = (...names: string[]) =>
  process.platform === 'win32' ? join('C:\\tmp', ...names) : `/tmp/${names.join('/')}`;

const databases: Db[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function world() {
  const db = openDatabase(':memory:');
  databases.push(db);
  const profiles = new ProfileStore(db);
  const sessions = new SessionStore(db);
  const conversations = new ConversationStore(db);
  const profile = profiles.create({ name: 'links', branch_prefix: '' });
  const other = profiles.create({ name: 'links-other', branch_prefix: '' });
  const repo = new RepoStore(db).create({
    path: hostTmp('links-repo'),
    default_base_branch: 'main',
    onboarding_notes: null,
    fetch_enabled: false,
  });
  const projects = new ProjectStore(db);
  const project = projects.create({ profile_id: profile.id, repo_id: repo.id, name: 'p' });
  const second = projects.create({ profile_id: profile.id, repo_id: repo.id, name: 'p2' });
  const otherProject = projects.create({ profile_id: other.id, repo_id: repo.id, name: 'q' });
  const worktree = hostTmp('links-worktree');
  const conversation = (ref: string, profileId = profile.id) =>
    conversations.upsert(profileId, 'claude-code', null, { ref, cwd: worktree }).id;
  const placement = (
    conversationId: number | null,
    at: string,
    options: {
      project?: string;
      archived?: boolean;
      kind?: 'agent' | 'terminal' | 'huddle';
      aliasOf?: string;
    } = {},
  ) => {
    const id = sessions.create({
      id: randomUUID(),
      project_id: options.project ?? project.id,
      account_id: null,
      conversation_id: conversationId,
      // One worktree each: a conversation has one placement per project and worktree.
      worktree_path: hostTmp('links-worktree', randomUUID()),
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      kind: options.kind ?? 'agent',
      agent_type: options.kind === undefined || options.kind === 'agent' ? 'claude-code' : null,
      ...(options.kind === 'huddle' ? { huddle_id: '0'.repeat(32) } : {}),
      title: null,
      skip_permissions: false,
    }).id;
    db.prepare(`UPDATE sessions SET updated_at = ? WHERE id = ?`).run(at, id);
    if (options.archived)
      db.prepare(`UPDATE sessions SET status = 'archived' WHERE id = ?`).run(id);
    if (options.aliasOf)
      db.prepare(
        `UPDATE sessions SET conversation_id = NULL, placement_alias_of = ? WHERE id = ?`,
      ).run(options.aliasOf, id);
    return id;
  };
  return { db, sessions, profile, other, project, second, otherProject, conversation, placement };
}

it('links the newest placement that is not archived, else the newest archived one, else none', () => {
  const w = world();
  const two = w.conversation('two');
  const archivedOnly = w.conversation('archived-only');
  const none = w.conversation('none');
  const aliased = w.conversation('aliased');
  w.placement(two, '2026-12-14T10:00:00.000Z');
  const newest = w.placement(two, '2026-12-15T10:00:00.000Z');
  // Newer, but archived: the live one wins.
  w.placement(two, '2026-12-16T10:00:00.000Z', { archived: true });
  w.placement(archivedOnly, '2026-12-14T10:00:00.000Z', { archived: true });
  const newestArchived = w.placement(archivedOnly, '2026-12-15T10:00:00.000Z', { archived: true });
  // A terminal or huddle placement is never chosen, even when newest.
  w.placement(none, '2026-12-16T12:00:00.000Z', { kind: 'terminal' });
  const canonical = w.placement(aliased, '2026-12-10T10:00:00.000Z', { archived: true });
  const alias = w.placement(null, '2026-12-16T10:00:00.000Z', { aliasOf: canonical });
  const links = w.sessions.linkedPlacements(w.profile.id, [two, archivedOnly, none, aliased]);
  expect(links.get(two)).toEqual({ project: w.project.id, session: newest });
  expect(links.get(archivedOnly)).toEqual({ project: w.project.id, session: newestArchived });
  expect(links.has(none)).toBe(false);
  expect(links.get(aliased)).toEqual({ project: w.project.id, session: alias });
  // Another profile's conversation is never linked.
  expect(w.sessions.linkedPlacements(w.other.id, [two]).size).toBe(0);
});

it('prefers a placement in the project a search was narrowed to', () => {
  const w = world();
  const c = w.conversation('c');
  const elsewhere = w.placement(c, '2026-12-16T10:00:00.000Z', { project: w.second.id });
  const inProject = w.placement(c, '2026-12-10T10:00:00.000Z', { archived: true });
  expect(w.sessions.linkedPlacements(w.profile.id, [c]).get(c)?.session).toBe(elsewhere);
  expect(w.sessions.linkedPlacements(w.profile.id, [c], w.project.id).get(c)?.session).toBe(
    inProject,
  );
});

it('never chooses a huddle placement, which holds no conversation of its own', () => {
  const w = world();
  const c = w.conversation('c');
  const agent = w.placement(c, '2026-12-10T10:00:00.000Z');
  w.placement(null, '2026-12-16T10:00:00.000Z', { kind: 'huddle' });
  expect(w.sessions.linkedPlacements(w.profile.id, [c]).get(c)?.session).toBe(agent);
});

it("reads a project's conversations newest first, archived ones included, missing ones not", () => {
  const w = world();
  const a = w.conversation('a');
  const b = w.conversation('b');
  const gone = w.conversation('gone');
  const outside = w.conversation('outside');
  w.placement(a, '2026-12-14T10:00:00.000Z', { archived: true });
  w.placement(b, '2026-12-15T10:00:00.000Z');
  w.placement(gone, '2026-12-16T10:00:00.000Z');
  w.placement(outside, '2026-12-16T10:00:00.000Z', { project: w.second.id });
  w.db.prepare(`UPDATE agent_conversations SET missing = 1 WHERE id = ?`).run(gone);
  expect(w.sessions.projectConversations(w.profile.id, w.project.id, 2_001)).toEqual([b, a]);
  expect(w.sessions.projectConversations(w.profile.id, w.project.id, 1)).toEqual([b]);
  expect(w.sessions.projectConversations(w.other.id, w.project.id, 10)).toEqual([]);
});
