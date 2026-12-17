/**
 * The recent placements the history index checks first (memory and history
 * M8b, roadmap D5): the conversations of a profile's placements active since
 * a time, newest first, whether a legacy placement recorded its activity in
 * `last_activity_at` or a runtime placement in `updated_at`.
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

it('names the conversations of the most recently active placements, newest first, within the profile', () => {
  const db = openDatabase(':memory:');
  databases.push(db);
  const profiles = new ProfileStore(db);
  const sessions = new SessionStore(db);
  const conversations = new ConversationStore(db);
  const profile = profiles.create({ name: 'recent', branch_prefix: '' });
  const other = profiles.create({ name: 'recent-other', branch_prefix: '' });
  const repo = new RepoStore(db).create({
    path: hostTmp('recent-repo'),
    default_base_branch: 'main',
    onboarding_notes: null,
    fetch_enabled: false,
  });
  const projects = new ProjectStore(db);
  const project = projects.create({ profile_id: profile.id, repo_id: repo.id, name: 'p' });
  const otherProject = projects.create({ profile_id: other.id, repo_id: repo.id, name: 'q' });
  const worktree = hostTmp('recent-worktree');
  const conversation = (ref: string, profileId = profile.id) =>
    conversations.upsert(profileId, 'claude-code', null, { ref, cwd: worktree }).id;
  const placement = (conversationId: number, at: string, projectId = project.id) => {
    const id = sessions.create({
      id: randomUUID(),
      project_id: projectId,
      account_id: null,
      conversation_id: conversationId,
      worktree_path: worktree,
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      kind: 'agent',
      agent_type: 'claude-code',
      title: null,
      skip_permissions: false,
    }).id;
    db.prepare(`UPDATE sessions SET updated_at = ? WHERE id = ?`).run(at, id);
    return id;
  };
  const old = conversation('old');
  const runtime = conversation('runtime');
  const legacy = conversation('legacy');
  const elsewhere = conversation('elsewhere', other.id);
  placement(old, '2026-12-14T10:00:00.000Z');
  placement(runtime, '2026-12-16T09:00:00.000Z');
  // A legacy placement's activity is newer than its row's update.
  const legacyPlacement = placement(legacy, '2026-12-15T10:00:00.000Z');
  sessions.touchActivity(legacyPlacement, '2026-12-16T11:00:00.000Z');
  placement(elsewhere, '2026-12-16T11:30:00.000Z', otherProject.id);

  const since = '2026-12-15T12:00:00.000Z';
  expect(sessions.recentConversations(profile.id, since, 64)).toEqual([legacy, runtime]);
  expect(sessions.recentConversations(profile.id, since, 1)).toEqual([legacy]);
  expect(sessions.recentConversations(other.id, since, 64)).toEqual([elsewhere]);
});
