import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { accountSchema, sessionSchema } from '@puddle/shared';
import { defaultAdapters } from '../../src/agents/defaults.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { DATABASE_SCHEMA_VERSION } from '../../src/db/migrations/index.js';
import { AccountStore } from '../../src/db/stores/accounts.js';
import { ProfileStore } from '../../src/db/stores/profiles.js';
import { ProjectStore } from '../../src/db/stores/projects.js';
import { RepoStore } from '../../src/db/stores/repos.js';
import { SessionStore } from '../../src/db/stores/sessions.js';
import { writeHistoricalDatabase } from '../helpers/db/historical.js';

/**
 * Migration 062 (peer agents X7): every account gains `peer_access` and
 * `peer_note`, every session `peer_control`. Existing Gemini CLI and
 * Antigravity accounts become `off` until the owner answers open question 4
 * (roadmap D11), and every other account `full`. No note is written and no
 * chat gets a switch of its own.
 */
const AGENTS = ['claude-code', 'codex', 'opencode', 'gemini-cli', 'antigravity'] as const;
const EXPECTED: Record<(typeof AGENTS)[number], string> = {
  'claude-code': 'full',
  codex: 'full',
  opencode: 'full',
  'gemini-cli': 'off',
  antigravity: 'off',
};

const homes: string[] = [];
const dbs: Db[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) if (db.open) db.close();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function seeded() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'puddle-peer-access-')));
  homes.push(home);
  const db = openDatabase(join(home, 'db.sqlite'));
  dbs.push(db);
  const profile = new ProfileStore(db).create({ name: 'main', branch_prefix: '' });
  const repo = new RepoStore(db).create({
    path: home,
    default_base_branch: 'main',
    onboarding_notes: null,
    fetch_enabled: false,
  });
  const project = new ProjectStore(db).create({
    profile_id: profile.id,
    repo_id: repo.id,
    name: 'main',
  });
  const accounts = new AccountStore(db);
  const ids = Object.fromEntries(
    AGENTS.map((agent) => [
      agent,
      accounts.create({
        profile_id: profile.id,
        agent_type: agent,
        label: 'work',
        config_dir: join(home, agent),
        skip_permissions_default: false,
      }).id,
    ]),
  ) as Record<(typeof AGENTS)[number], number>;
  const session = new SessionStore(db).create({
    id: randomUUID(),
    project_id: project.id,
    account_id: ids.codex,
    worktree_path: home,
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    kind: 'agent',
    agent_type: 'codex',
    title: null,
    skip_permissions: false,
  });
  return { home, db, ids, session };
}

it('turns existing Gemini CLI and Antigravity accounts off and every other account full', () => {
  const f = seeded();
  const file = join(f.home, 'old.sqlite');
  writeHistoricalDatabase(f.db, file, 61);
  const db = openDatabase(file);
  dbs.push(db);
  expect(db.pragma('user_version', { simple: true })).toBe(DATABASE_SCHEMA_VERSION);
  const rows = db
    .prepare('SELECT agent_type, peer_access, peer_note FROM accounts ORDER BY id')
    .all() as Array<{ agent_type: string; peer_access: string; peer_note: string | null }>;
  expect(rows).toEqual(
    AGENTS.map((agent) => ({ agent_type: agent, peer_access: EXPECTED[agent], peer_note: null })),
  );
  // The store reads them back on the wire shape.
  const accounts = new AccountStore(db);
  for (const agent of AGENTS) {
    const account = accountSchema.parse(accounts.get(f.ids[agent]));
    expect(account.peer_access, agent).toBe(EXPECTED[agent]);
    expect(account.peer_note, agent).toBeNull();
  }
  // No chat gets a switch of its own: it follows the profile.
  expect(db.prepare('SELECT peer_control FROM sessions WHERE id = ?').get(f.session.id)).toEqual({
    peer_control: null,
  });
  expect(sessionSchema.parse(new SessionStore(db).get(f.session.id))).not.toHaveProperty(
    'peer_control',
  );
  expect(db.pragma('foreign_key_check')).toEqual([]);
});

it('refuses a stored access, a note or a switch outside the allowed values', () => {
  const f = seeded();
  const id = f.ids.codex;
  expect(() =>
    f.db.prepare(`UPDATE accounts SET peer_access = 'sometimes' WHERE id = ?`).run(id),
  ).toThrow(/CHECK/);
  expect(() =>
    f.db.prepare(`UPDATE accounts SET peer_note = ? WHERE id = ?`).run('a'.repeat(281), id),
  ).toThrow(/CHECK/);
  f.db.prepare(`UPDATE accounts SET peer_note = ? WHERE id = ?`).run('a'.repeat(280), id);
  expect(() =>
    f.db.prepare(`UPDATE sessions SET peer_control = 2 WHERE id = ?`).run(f.session.id),
  ).toThrow(/CHECK/);
});

it('gives a new account full unless its adapter declares off, which only Gemini CLI and Antigravity do', () => {
  const f = seeded();
  const accounts = new AccountStore(f.db);
  const created = accounts.create({
    profile_id: accounts.get(f.ids.codex).profile_id,
    agent_type: 'codex',
    label: 'second',
    config_dir: join(f.home, 'second'),
    skip_permissions_default: false,
  });
  expect(created.peer_access).toBe('full');
  const off = accounts.create({
    profile_id: created.profile_id,
    agent_type: 'gemini-cli',
    label: 'second',
    config_dir: join(f.home, 'gemini-second'),
    skip_permissions_default: false,
    peer_access: 'off',
  });
  expect(off.peer_access).toBe('off');
  expect(
    Object.fromEntries(defaultAdapters.map((adapter) => [adapter.id, adapter.peerAccessDefault])),
  ).toEqual({
    'claude-code': undefined,
    codex: undefined,
    opencode: undefined,
    'gemini-cli': 'off',
    antigravity: 'off',
  });
});
