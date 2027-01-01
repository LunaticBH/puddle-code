import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from '@puddle/shared';
import { assertFakeExecutable, writeFakeExecutable } from '../../helpers/fake-executable.js';
import { AdapterRegistry } from '../../../src/agents/registry.js';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { clearBinaryCache } from '../../../src/agents/binary.js';
import { openDatabase, type Db } from '../../../src/db/db.js';
import { AccountStore } from '../../../src/db/stores/accounts.js';
import { ProfileStore } from '../../../src/db/stores/profiles.js';
import { ProjectStore } from '../../../src/db/stores/projects.js';
import { RepoStore } from '../../../src/db/stores/repos.js';
import { RuntimeLimitStore } from '../../../src/db/stores/runtime-limits.js';
import { SessionStore } from '../../../src/db/stores/sessions.js';
import { ensureHome, resolvePaths, type PuddlePaths } from '../../../src/paths.js';
import {
  selectContinueTarget,
  sourceContinueCapacity,
} from '../../../src/sessions/migration/target.js';
import {
  accountResetTime,
  resetTimeReader,
  tryAgainText,
} from '../../../src/sessions/migration/reset-time.js';
import { folderTrustOutlook } from '../../../src/sessions/migration/folder-trust.js';

/**
 * Target selection for auto-continue (SPEC §5, "Auto-continue"). The real
 * Claude adapter runs against a fake `claude` on a PATH that holds nothing
 * else, so the real binary can never run. The shim uses shell builtins only
 * and answers from a script in each account's config directory.
 *
 * One database serves the whole file: the `/usage` cache is keyed by account
 * id in module memory, so every test needs ids no earlier test used.
 */

const SHIM = `#!/bin/sh
printf '%s\\n' "$*" >> "$CLAUDE_CONFIG_DIR/fake-calls"
. "$CLAUDE_CONFIG_DIR/fake-claude.sh"
`;

/**
 * Windows cannot start the shell script above, so there the fake is Node
 * behind an npm-style `claude.cmd` (`writeFakeExecutable`), with Node's own
 * folder after `bin` on the PATH. It logs its arguments the same way and
 * answers from `fake-claude.json` in the account's folder.
 */
const WINDOWS = process.platform === 'win32';
const NODE_SHIM = `import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const dir = process.env.CLAUDE_CONFIG_DIR;
const args = process.argv.slice(2);
appendFileSync(join(dir, 'fake-calls'), args.join(' ') + '\\n');
const fake = JSON.parse(readFileSync(join(dir, 'fake-claude.json'), 'utf8'));
if (args[0] === 'auth') {
  const loggedIn = fake.keyLogin ? Boolean(process.env.ANTHROPIC_API_KEY) : fake.loggedIn;
  process.stdout.write(JSON.stringify({ loggedIn }) + '\\n');
} else if (args[0] === '-p') {
  process.stdout.write(fake.usage.join('\\n') + '\\n');
}
`;

let home: string;
let bin: string;
let paths: PuddlePaths;
let db: Db;
let accounts: AccountStore;
let profiles: ProfileStore;
let limits: RuntimeLimitStore;
const adapters = new AdapterRegistry([claudeCode]);

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'puddle-auto-continue-'));
  bin = join(home, 'bin');
  mkdirSync(bin, { mode: 0o700 });
  if (WINDOWS) writeFakeExecutable(bin, 'claude', NODE_SHIM);
  else writeFileSync(join(bin, 'claude'), SHIM, { mode: 0o700 });
  paths = resolvePaths(join(home, 'puddle'));
  ensureHome(paths);
  db = openDatabase(paths.dbFile);
  accounts = new AccountStore(db);
  profiles = new ProfileStore(db);
  limits = new RuntimeLimitStore(db);
});

afterAll(() => {
  db.close();
  rmSync(home, { recursive: true, force: true });
});

beforeEach(() => {
  clearBinaryCache();
  const path = WINDOWS ? [bin, dirname(process.execPath)].join(';') : bin;
  if (WINDOWS) assertFakeExecutable('claude', path, bin);
  vi.stubEnv('PATH', path);
});

afterEach(() => {
  vi.unstubAllEnvs();
  clearBinaryCache();
});

interface FakeAccount {
  loggedIn?: boolean;
  /** `auth status` reports a login only while an API key is in the environment. */
  keyLogin?: boolean;
  /** Lines `claude -p /usage` prints, or none for an unrecognised answer. */
  usage?: string[];
  /** Status line snapshot written to `puddle-status.json`. */
  snapshot?: { ageMs: number; windows: Record<string, { used: number; resetsInMs: number }> };
  /** The account opted in to running without permission prompts. */
  skip?: boolean;
}

function profile(): string {
  return profiles.create({ name: `p-${randomUUID().slice(0, 8)}`, branch_prefix: '' }).id;
}

function account(profileId: string, label: string, fake: FakeAccount = {}): Account {
  const dir = paths.accountConfigDir(profileId, 'claude-code', label);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  answers(dir, fake);
  if (fake.snapshot) {
    const now = Date.now();
    const rateLimits = Object.fromEntries(
      Object.entries(fake.snapshot.windows).map(([key, window]) => [
        key,
        {
          used_percentage: window.used,
          resets_at: Math.floor((now + window.resetsInMs) / 1000),
        },
      ]),
    );
    writeFileSync(
      join(dir, 'puddle-status.json'),
      JSON.stringify({
        captured_at: new Date(now - fake.snapshot.ageMs).toISOString(),
        context_used_percentage: null,
        total_cost_usd: null,
        model: null,
        rate_limits: rateLimits,
      }),
    );
  }
  return accounts.create({
    profile_id: profileId,
    agent_type: 'claude-code',
    label,
    config_dir: dir,
    skip_permissions_default: fake.skip ?? false,
  });
}

/** What the fake `claude` answers in the account folder `dir`, written again on each call. */
function answers(dir: string, fake: Pick<FakeAccount, 'loggedIn' | 'keyLogin' | 'usage'>): void {
  if (WINDOWS)
    writeFileSync(
      join(dir, 'fake-claude.json'),
      JSON.stringify({
        loggedIn: fake.loggedIn ?? true,
        keyLogin: fake.keyLogin ?? false,
        usage: fake.usage ?? [],
      }),
    );
  const usage = (fake.usage ?? []).map((line) => line.replace(/%/g, '%%')).join('\\n');
  writeFileSync(
    join(dir, 'fake-claude.sh'),
    [
      'case "$1" in',
      fake.keyLogin
        ? `  auth) if [ -n "$ANTHROPIC_API_KEY" ]; then printf '{"loggedIn": true}\\n'; else printf '{"loggedIn": false}\\n'; fi ;;`
        : `  auth) printf '{"loggedIn": ${fake.loggedIn ?? true}}\\n' ;;`,
      `  -p) printf '${usage}\\n' ;;`,
      'esac',
      '',
    ].join('\n'),
  );
}

function calls(target: Account): string[] {
  const file = join(target.config_dir, 'fake-calls');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
}

/** Records a usage limit an owner on `limited` reported `ageMs` ago. */
function recordLimit(profileId: string, limited: Account, ageMs: number): void {
  const repoPath = join(home, `repo-${randomUUID()}`);
  mkdirSync(repoPath);
  const repo = new RepoStore(db).create({
    path: repoPath,
    default_base_branch: 'main',
    onboarding_notes: null,
    fetch_enabled: false,
  });
  const project = new ProjectStore(db).create({
    profile_id: profileId,
    repo_id: repo.id,
    name: `project-${randomUUID().slice(0, 8)}`,
  });
  const session = new SessionStore(db).create({
    id: randomUUID(),
    project_id: project.id,
    account_id: limited.id,
    worktree_path: repoPath,
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    branch_owned: true,
    kind: 'agent',
    agent_type: 'claude-code',
    agent_mode: 'interactive',
    title: null,
    skip_permissions: false,
  });
  const runtimeId = randomUUID();
  db.prepare(
    `INSERT INTO runtime_bindings (runtime_id, incarnation, launch_id, launch_fingerprint,
      profile_id, project_id, launch_session_id, active_session_id, account_id, agent_type,
      canonical_worktree_path, build, protocol_major, protocol_minor, release_path, state,
      created_at, ended_at)
    VALUES (?, ?, ?, 'f', ?, ?, ?, ?, ?, 'claude-code', ?, 'test', 1, 2, ?, 'exited', ?, ?)`,
  ).run(
    runtimeId,
    randomUUID(),
    randomUUID(),
    profileId,
    project.id,
    session.id,
    session.id,
    limited.id,
    repoPath,
    repoPath,
    new Date().toISOString(),
    new Date().toISOString(),
  );
  limits.observe(runtimeId, session.id, {
    id: randomUUID(),
    segment_id: randomUUID(),
    observed_at: new Date(Date.now() - ageMs).toISOString(),
    source: 'hook',
  });
}

const deps = () => ({ accounts, adapters, profiles, limits, paths });
const MINUTE = 60_000;

describe('auto-continue target selection', () => {
  it('picks the account whose smallest remaining capacity is the largest', async () => {
    const p = profile();
    const source = account(p, 'source', { usage: ['Current session: 99% used'] });
    account(p, 'narrow', {
      usage: ['Current session: 10% used', 'Current week (all models): 70% used'],
    });
    const wide = account(p, 'wide', {
      usage: ['Current session: 40% used', 'Current week (all models): 20% used'],
    });
    account(p, 'even', {
      usage: ['Current session: 50% used', 'Current week (all models): 50% used'],
    });

    const result = await selectContinueTarget(deps(), source.id);

    expect(result.target?.account_id).toBe(wide.id);
    expect(result.target?.remaining_percentage).toBe(60);
    expect(result.target?.usage_source).toBe('usage');
    expect(result.candidates.map((c) => c.remaining_percentage)).toEqual([30, 60, 50]);
    // The source account is never a candidate and is never probed.
    expect(result.candidates.some((c) => c.account_id === source.id)).toBe(false);
    expect(calls(source)).toEqual([]);
  });

  it('breaks a tie by the lowest account id', async () => {
    const p = profile();
    const source = account(p, 'source');
    const first = account(p, 'first', { usage: ['Current session: 30% used'] });
    account(p, 'second', { usage: ['Current session: 30% used'] });

    const result = await selectContinueTarget(deps(), source.id);

    expect(result.target?.account_id).toBe(first.id);
  });

  it('leaves out accounts of another agent or profile', async () => {
    const p = profile();
    const source = account(p, 'source');
    const elsewhere = account(profile(), 'elsewhere', { usage: ['Current session: 1% used'] });
    const codexDir = paths.accountConfigDir(p, 'codex', 'codex');
    mkdirSync(codexDir, { recursive: true });
    accounts.create({
      profile_id: p,
      agent_type: 'codex',
      label: 'codex',
      config_dir: codexDir,
      skip_permissions_default: false,
    });

    const result = await selectContinueTarget(deps(), source.id);

    expect(result).toEqual({ target: null, reason: 'no_candidates', candidates: [] });
    expect(calls(elsewhere)).toEqual([]);
  });

  it('excludes logged-out accounts without probing their usage', async () => {
    const p = profile();
    const source = account(p, 'source');
    const out = account(p, 'out', { loggedIn: false, usage: ['Current session: 1% used'] });
    const fine = account(p, 'fine', { usage: ['Current session: 70% used'] });

    const result = await selectContinueTarget(deps(), source.id);

    expect(result.target?.account_id).toBe(fine.id);
    expect(result.candidates.find((c) => c.account_id === out.id)?.outcome).toBe('logged_out');
    expect(calls(out)).toEqual(['auth status']);
  });

  it('checks the login without an API key from the daemon environment', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-test-key');
    const p = profile();
    const source = account(p, 'source');
    const keyOnly = account(p, 'key-only', { keyLogin: true, usage: ['Current session: 1% used'] });
    const fine = account(p, 'fine', { usage: ['Current session: 70% used'] });

    const result = await selectContinueTarget(deps(), source.id);

    expect(result.target?.account_id).toBe(fine.id);
    expect(result.candidates.find((c) => c.account_id === keyOnly.id)?.outcome).toBe('logged_out');
    expect(calls(keyOnly).some((line) => line.startsWith('-p'))).toBe(false);
  });

  it('excludes accounts whose usage is unknown, and fails closed when none is known', async () => {
    const p = profile();
    const source = account(p, 'source');
    const unknown = account(p, 'unknown', { usage: [] });

    const result = await selectContinueTarget(deps(), source.id);

    expect(result.target).toBeNull();
    expect(result.reason).toBe('no_eligible');
    expect(result.candidates).toEqual([
      {
        account_id: unknown.id,
        outcome: 'usage_unknown',
        remaining_percentage: null,
        usage_source: null,
      },
    ]);
  });

  it('excludes an account with no capacity left', async () => {
    const p = profile();
    const source = account(p, 'source');
    const spent = account(p, 'spent', {
      usage: ['Current session: 5% used', 'Current week (all models): 100% used'],
    });

    const result = await selectContinueTarget(deps(), source.id);

    expect(result.target).toBeNull();
    expect(result.candidates[0]).toMatchObject({
      account_id: spent.id,
      outcome: 'exhausted',
      remaining_percentage: 0,
    });
  });

  it('lets a fresh status line snapshot outweigh a lower /usage reading', async () => {
    const p = profile();
    const source = account(p, 'source');
    const busy = account(p, 'busy', {
      usage: ['Current session: 10% used'],
      snapshot: {
        ageMs: 2 * MINUTE,
        windows: { five_hour: { used: 80, resetsInMs: 60 * MINUTE } },
      },
    });
    const calm = account(p, 'calm', { usage: ['Current session: 50% used'] });

    const result = await selectContinueTarget(deps(), source.id);

    expect(result.target?.account_id).toBe(calm.id);
    expect(result.candidates.find((c) => c.account_id === busy.id)).toMatchObject({
      outcome: 'eligible',
      remaining_percentage: 20,
      usage_source: 'both',
    });
  });

  it('uses a fresh snapshot on its own when /usage answers nothing, for an agent whose windows all hold every model', async () => {
    const p = profile();
    const source = account(p, 'source');
    const snap = account(p, 'snap', {
      usage: [],
      snapshot: {
        ageMs: MINUTE,
        windows: {
          five_hour: { used: 30, resetsInMs: 60 * MINUTE },
          seven_day: { used: 45, resetsInMs: 3 * 24 * 60 * MINUTE },
        },
      },
    });
    // Claude's own reader without its model scopes (K19 review, below).
    const unscoped = new AdapterRegistry([{ ...claudeCode, usageScopes: undefined }]);

    const result = await selectContinueTarget({ ...deps(), adapters: unscoped }, source.id);

    expect(result.target).toMatchObject({
      account_id: snap.id,
      remaining_percentage: 55,
      usage_source: 'live_report',
    });
  });

  it('knows no usage when /usage answers nothing for an agent with model windows, however fresh the snapshot (K19 review)', async () => {
    // The status line carries the whole account's windows only. b's Fable week
    // may be full, and only /usage would say so.
    const p = profile();
    const source = account(p, 'source');
    const b = account(p, 'b', {
      usage: [],
      snapshot: {
        ageMs: MINUTE,
        windows: {
          five_hour: { used: 26, resetsInMs: 60 * MINUTE },
          seven_day: { used: 40, resetsInMs: 3 * 24 * 60 * MINUTE },
        },
      },
    });

    for (const options of [{ model: 'fable' }, { model: 'haiku' }, {}]) {
      const result = await selectContinueTarget(deps(), source.id, options);
      expect(result.target).toBeNull();
      expect(result.candidates).toEqual([
        {
          account_id: b.id,
          outcome: 'usage_unknown',
          remaining_percentage: null,
          usage_source: null,
        },
      ]);
    }
  });

  it('ignores a snapshot older than ten minutes or past a window reset', async () => {
    const p = profile();
    const source = account(p, 'source');
    const stale = account(p, 'stale', {
      usage: ['Current session: 20% used'],
      snapshot: {
        ageMs: 11 * MINUTE,
        windows: { five_hour: { used: 95, resetsInMs: 60 * MINUTE } },
      },
    });
    const reset = account(p, 'reset', {
      usage: [],
      snapshot: { ageMs: MINUTE, windows: { five_hour: { used: 10, resetsInMs: -MINUTE } } },
    });

    const result = await selectContinueTarget(deps(), source.id);

    expect(result.target).toMatchObject({
      account_id: stale.id,
      remaining_percentage: 80,
      usage_source: 'usage',
    });
    expect(result.candidates.find((c) => c.account_id === reset.id)?.outcome).toBe('usage_unknown');
  });

  it('excludes an account limited in the last hour unless its usage now reads under 90%', async () => {
    const p = profile();
    const source = account(p, 'source');
    const still = account(p, 'still', { usage: ['Current session: 92% used'] });
    const recovered = account(p, 'recovered', { usage: ['Current session: 85% used'] });
    const earlier = account(p, 'earlier', { usage: ['Current session: 95% used'] });
    recordLimit(p, still, 30 * MINUTE);
    recordLimit(p, recovered, 30 * MINUTE);
    recordLimit(p, earlier, 2 * 60 * MINUTE);

    const result = await selectContinueTarget(deps(), source.id);

    const outcome = (a: Account) => result.candidates.find((c) => c.account_id === a.id)?.outcome;
    expect(outcome(still)).toBe('recently_limited');
    expect(outcome(earlier)).toBe('eligible');
    expect(result.target?.account_id).toBe(recovered.id);
  });

  it('excludes an account whose retention floor cannot be confirmed, before starting Claude', async () => {
    const p = profile();
    const source = account(p, 'source');
    const corrupt = account(p, 'corrupt', { usage: ['Current session: 1% used'] });
    writeFileSync(join(corrupt.config_dir, 'settings.json'), '{ not json');

    const result = await selectContinueTarget(deps(), source.id);

    expect(result.target).toBeNull();
    expect(result.candidates[0]?.outcome).toBe('retention_unconfirmed');
    // Any start of Claude in the directory, the login check included, may start its sweep.
    expect(calls(corrupt)).toEqual([]);
  });

  it('fails closed for a candidate whose check throws, and still answers for the others', async () => {
    const p = profile();
    const source = account(p, 'source');
    const broken = account(p, 'broken', { usage: ['Current session: 1% used'] });
    const fine = account(p, 'fine', { usage: ['Current session: 70% used'] });
    const throwing = new AdapterRegistry([
      {
        ...claudeCode,
        async subscriptionUsage(target: Account) {
          if (target.id === broken.id) throw new Error('probe failed');
          return claudeCode.subscriptionUsage!(target);
        },
      },
    ]);

    const result = await selectContinueTarget({ ...deps(), adapters: throwing }, source.id);

    expect(result.target?.account_id).toBe(fine.id);
    expect(result.candidates.find((c) => c.account_id === broken.id)).toEqual({
      account_id: broken.id,
      outcome: 'check_failed',
      remaining_percentage: null,
      usage_source: null,
    });
  });

  it('writes the retention floor before it probes /usage', async () => {
    const p = profile();
    const source = account(p, 'source');
    const fresh = account(p, 'fresh', { usage: ['Current session: 1% used'] });

    await selectContinueTarget(deps(), source.id);

    const settings = JSON.parse(readFileSync(join(fresh.config_dir, 'settings.json'), 'utf8')) as {
      cleanupPeriodDays?: number;
    };
    expect(settings.cleanupPeriodDays).toBe(3650);
  });

  it('checks nothing when the agent is not installed', async () => {
    const p = profile();
    const source = account(p, 'source');
    const other = account(p, 'other', { usage: ['Current session: 1% used'] });
    vi.stubEnv('PATH', join(home, 'nowhere'));
    clearBinaryCache();

    const result = await selectContinueTarget(deps(), source.id);

    expect(result).toEqual({ target: null, reason: 'not_installed', candidates: [] });
    expect(calls(other)).toEqual([]);
  });
});

/**
 * K19: a limit on one model is not a limit on the account. The windows are the
 * ones the usage route showed for the two real accounts on 2026-12-12: `b` had
 * "session 26%" and "week (Fable) 100%", `a` had "week (all models) 99%" and
 * "week (Fable) 83%". A Fable window counts only for a session that runs Fable.
 */
describe('auto-continue target selection per model', () => {
  const B = ['Current session: 26% used', 'Current week (Fable): 100% used'];
  const A = ['Current week (all models): 99% used', 'Current week (Fable): 83% used'];
  const outcome = (result: Awaited<ReturnType<typeof selectContinueTarget>>, candidate: Account) =>
    result.candidates.find((c) => c.account_id === candidate.id);

  it('takes b for a Haiku session that b can still run', async () => {
    const p = profile();
    const a = account(p, 'a', { usage: A });
    const b = account(p, 'b', { usage: B });

    const result = await selectContinueTarget(deps(), a.id, { model: 'haiku' });

    expect(result.target).toMatchObject({
      account_id: b.id,
      outcome: 'selected',
      remaining_percentage: 74,
    });
    expect(result.model).toBe('Haiku');
  });

  it('reads b as exhausted for a Fable session', async () => {
    const p = profile();
    const a = account(p, 'a', { usage: A });
    const b = account(p, 'b', { usage: B });

    const result = await selectContinueTarget(deps(), a.id, { model: 'fable' });

    expect(result.target).toBeNull();
    expect(result.reason).toBe('no_eligible');
    expect(outcome(result, b)).toMatchObject({ outcome: 'exhausted', remaining_percentage: 0 });
    expect(result.model).toBe('Fable');
  });

  it('takes a with 1% left for a Haiku session and for a Fable session', async () => {
    const p = profile();
    const b = account(p, 'b', { usage: B });
    const a = account(p, 'a', { usage: A });

    for (const model of ['haiku', 'claude-fable-5-2']) {
      const result = await selectContinueTarget(deps(), b.id, { model });
      expect(result.target).toMatchObject({ account_id: a.id, remaining_percentage: 1 });
    }
  });

  it('counts every window for a session whose model is not known', async () => {
    const p = profile();
    const a = account(p, 'a', { usage: A });
    const b = account(p, 'b', { usage: B });

    for (const options of [{}, { model: null }, { model: 'opusplan' }]) {
      const result = await selectContinueTarget(deps(), a.id, options);
      expect(outcome(result, b)).toMatchObject({ outcome: 'exhausted', remaining_percentage: 0 });
      expect(result.model).toBeUndefined();
    }
  });

  it('counts a window it cannot place for every model', async () => {
    const p = profile();
    const source = account(p, 'source');
    const odd = account(p, 'odd', {
      usage: ['Current session: 10% used', 'Current week (Opus & Fable): 100% used'],
    });

    const result = await selectContinueTarget(deps(), source.id, { model: 'haiku' });

    expect(outcome(result, odd)).toMatchObject({ outcome: 'exhausted', remaining_percentage: 0 });
  });

  it('knows no usage for a model when no window that applies to it is known', async () => {
    const p = profile();
    const source = account(p, 'source');
    const only = account(p, 'only', { usage: ['Current week (Fable): 20% used'] });

    const result = await selectContinueTarget(deps(), source.id, { model: 'haiku' });

    expect(outcome(result, only)).toMatchObject({
      outcome: 'usage_unknown',
      remaining_percentage: null,
    });
  });

  it('applies the recent limit rule to the windows of the session model only', async () => {
    const p = profile();
    const source = account(p, 'source');
    const b = account(p, 'b', {
      usage: ['Current session: 50% used', 'Current week (Fable): 95% used'],
    });
    recordLimit(p, b, 20 * MINUTE);

    const fable = await selectContinueTarget(deps(), source.id, { model: 'fable' });
    const haiku = await selectContinueTarget(deps(), source.id, { model: 'haiku' });
    const unknown = await selectContinueTarget(deps(), source.id);

    expect(outcome(fable, b)).toMatchObject({
      outcome: 'recently_limited',
      remaining_percentage: 5,
    });
    expect(haiku.target).toMatchObject({ account_id: b.id, remaining_percentage: 50 });
    expect(outcome(unknown, b)?.outcome).toBe('recently_limited');
  });

  it('counts the model a limit names when it agrees with the stored model (K19)', async () => {
    const p = profile();
    const a = account(p, 'a', { usage: A });
    const b = account(p, 'b', { usage: B });

    const result = await selectContinueTarget(deps(), a.id, {
      model: 'haiku',
      limitModel: 'Haiku',
    });

    expect(result.target).toMatchObject({ account_id: b.id, remaining_percentage: 74 });
    expect(result.model).toBe('Haiku');
  });

  it('counts every window when the limit names another model than the stored one', async () => {
    // The model was changed in the terminal, which Puddle does not see: fail closed.
    const p = profile();
    const a = account(p, 'a', { usage: A });
    const b = account(p, 'b', { usage: B });

    const result = await selectContinueTarget(deps(), a.id, {
      model: 'haiku',
      limitModel: 'Fable',
    });

    expect(outcome(result, b)).toMatchObject({ outcome: 'exhausted', remaining_percentage: 0 });
    expect(result.model).toBeUndefined();
  });

  it('counts every window when only the limit names a model', async () => {
    // Without a stored model the switch runs the other account's own default.
    const p = profile();
    const a = account(p, 'a', { usage: A });
    const b = account(p, 'b', { usage: B });

    for (const limitModel of ['Fable', 'Haiku']) {
      const result = await selectContinueTarget(deps(), a.id, { limitModel });
      expect(outcome(result, b)).toMatchObject({ outcome: 'exhausted' });
      expect(result.model).toBeUndefined();
    }
  });
});

/**
 * K12: a session that runs without permission prompts continues only on an
 * account that would run it the same way, or the continued turn stalls at the
 * first prompt with nobody there to answer it.
 */
describe('auto-continue target selection for a session without prompts', () => {
  const prompts = (id: number) => ({
    account_id: id,
    outcome: 'prompts',
    remaining_percentage: null,
    usage_source: null,
  });

  it('considers only accounts that run without prompts, and never starts Claude for the others', async () => {
    const p = profile();
    profiles.patchSettings(p, { allowSkipPermissions: true });
    const source = account(p, 'source', { skip: true });
    const asks = account(p, 'asks', { usage: ['Current session: 1% used'] });
    const unattended = account(p, 'unattended', {
      skip: true,
      usage: ['Current session: 60% used'],
    });

    const result = await selectContinueTarget(deps(), source.id, { skipPermissions: true });

    expect(result.target?.account_id).toBe(unattended.id);
    expect(result.candidates.find((c) => c.account_id === asks.id)).toEqual(prompts(asks.id));
    expect(calls(asks)).toEqual([]);
  });

  it('answers with its own reason when no account runs without prompts', async () => {
    const p = profile();
    profiles.patchSettings(p, { allowSkipPermissions: true });
    const source = account(p, 'source', { skip: true });
    const asks = account(p, 'asks', { usage: ['Current session: 1% used'] });

    const result = await selectContinueTarget(deps(), source.id, { skipPermissions: true });

    expect(result).toEqual({
      target: null,
      reason: 'no_unattended',
      candidates: [prompts(asks.id)],
    });
    expect(calls(asks)).toEqual([]);
  });

  it('needs the profile gate as well as the account opt-in', async () => {
    const p = profile();
    const source = account(p, 'source', { skip: true });
    const opted = account(p, 'opted', { skip: true, usage: ['Current session: 1% used'] });

    const result = await selectContinueTarget(deps(), source.id, { skipPermissions: true });

    expect(result).toEqual({
      target: null,
      reason: 'no_unattended',
      candidates: [prompts(opted.id)],
    });
    expect(calls(opted)).toEqual([]);
  });

  it('keeps the old reason when an account without prompts is there but cannot take it', async () => {
    const p = profile();
    profiles.patchSettings(p, { allowSkipPermissions: true });
    const source = account(p, 'source', { skip: true });
    account(p, 'out', { skip: true, loggedIn: false });

    const result = await selectContinueTarget(deps(), source.id, { skipPermissions: true });

    expect(result.target).toBeNull();
    expect(result.reason).toBe('no_eligible');
  });

  it('still chooses by capacity alone for a session with prompts', async () => {
    const p = profile();
    profiles.patchSettings(p, { allowSkipPermissions: true });
    const source = account(p, 'source');
    const asks = account(p, 'asks', { usage: ['Current session: 1% used'] });
    account(p, 'unattended', { skip: true, usage: ['Current session: 60% used'] });

    const result = await selectContinueTarget(deps(), source.id, { skipPermissions: false });

    expect(result.target?.account_id).toBe(asks.id);
  });
});

/**
 * Folder trust (SPEC §5, "Folder trust"): an automatic switch never picks an
 * account whose Claude would stop at "Is this a project you created or one you
 * trust?" with nobody there. The real adapter reads each account's
 * `.claude.json`. An account whose answer cannot be carried (here: it has no
 * `.claude.json`, which Puddle never creates) reads as one that would ask.
 */
describe('auto-continue target selection and the folder trust question', () => {
  const asks = (id: number) => ({
    account_id: id,
    outcome: 'folder_trust',
    remaining_percentage: null,
    usage_source: null,
  });
  const trustDeps = () => ({
    ...deps(),
    folderTrust: (source: Account, target: Account, folder: string) =>
      folderTrustOutlook(
        { paths, sessions: { listByStatus: () => [] } },
        claudeCode,
        source,
        target,
        folder,
      ),
  });
  const folder = () => join(home, `folder-${randomUUID()}`);
  const accepts = (target: Account, path: string | null) =>
    writeFileSync(
      join(target.config_dir, '.claude.json'),
      JSON.stringify({
        hasCompletedOnboarding: true,
        projects: path === null ? {} : { [path]: { hasTrustDialogAccepted: true } },
      }),
    );

  it('skips an account that would ask, without starting Claude there, and picks one the answer reaches', async () => {
    const p = profile();
    const work = folder();
    const source = account(p, 'source', { usage: ['Current session: 99% used'] });
    accepts(source, work);
    const fresh = account(p, 'fresh', { usage: ['Current session: 1% used'] });
    const known = account(p, 'known', { usage: ['Current session: 60% used'] });
    accepts(known, null);

    const result = await selectContinueTarget(trustDeps(), source.id, { folder: work });

    expect(result.target?.account_id).toBe(known.id);
    expect(result.candidates.find((c) => c.account_id === fresh.id)).toEqual(asks(fresh.id));
    expect(calls(fresh)).toEqual([]);
  });

  it('takes an account that already trusts the folder, even when the source never did', async () => {
    const p = profile();
    const work = folder();
    const source = account(p, 'source', { usage: ['Current session: 99% used'] });
    accepts(source, null);
    const trusted = account(p, 'trusted', { usage: ['Current session: 30% used'] });
    accepts(trusted, work);
    const other = account(p, 'other', { usage: ['Current session: 1% used'] });
    accepts(other, null);

    const result = await selectContinueTarget(trustDeps(), source.id, { folder: work });

    expect(result.target?.account_id).toBe(trusted.id);
    expect(result.candidates.find((c) => c.account_id === other.id)).toEqual(asks(other.id));
  });

  it('answers with its own reason when every other account would ask', async () => {
    const p = profile();
    const work = folder();
    const source = account(p, 'source', { usage: ['Current session: 99% used'] });
    accepts(source, null);
    const other = account(p, 'other', { usage: ['Current session: 1% used'] });
    accepts(other, null);

    const result = await selectContinueTarget(trustDeps(), source.id, { folder: work });

    expect(result).toEqual({ target: null, reason: 'no_trusted', candidates: [asks(other.id)] });
    expect(calls(other)).toEqual([]);
  });

  it('names capacity as well when some other account was left out for it (K16 review)', async () => {
    const p = profile();
    const work = folder();
    const source = account(p, 'source', { usage: ['Current session: 99% used'] });
    accepts(source, null);
    const asking = account(p, 'asking', { usage: ['Current session: 1% used'] });
    accepts(asking, null);
    const spent = account(p, 'spent', {
      usage: ['Current session: 5% used', 'Current week (all models): 100% used'],
    });
    accepts(spent, work);

    const result = await selectContinueTarget(trustDeps(), source.id, { folder: work });

    expect(result.target).toBeNull();
    expect(result.reason).toBe('no_trusted_capacity');
    expect(result.candidates.map((c) => [c.account_id, c.outcome])).toEqual([
      [asking.id, 'folder_trust'],
      [spent.id, 'exhausted'],
    ]);
  });

  it('keeps the permission reason when an account would also prompt', async () => {
    const p = profile();
    profiles.patchSettings(p, { allowSkipPermissions: true });
    const work = folder();
    const source = account(p, 'source', { skip: true });
    accepts(source, null);
    account(p, 'prompting', { usage: ['Current session: 1% used'] });

    const result = await selectContinueTarget(trustDeps(), source.id, {
      folder: work,
      skipPermissions: true,
    });

    expect(result.reason).toBe('no_unattended');
  });

  it('reads no folder trust without a folder, so choosing stays by capacity', async () => {
    const p = profile();
    const source = account(p, 'source', { usage: ['Current session: 99% used'] });
    const fresh = account(p, 'fresh', { usage: ['Current session: 1% used'] });

    const result = await selectContinueTarget(trustDeps(), source.id);

    expect(result.target?.account_id).toBe(fresh.id);
  });
});

describe('the reset of a limit and the source at it (K13)', () => {
  const DAY = 24 * 60 * MINUTE;
  const EVERY = { model: null, limitModel: null };

  it('reads the latest reset of the status line windows that hold the account', () => {
    const p = profile();
    const read = resetTimeReader({ accounts, adapters });
    // An old report is still read: within a window usage only grows.
    const one = account(p, 'one', {
      snapshot: {
        ageMs: 2 * 60 * MINUTE,
        windows: {
          five_hour: { used: 100, resetsInMs: 90 * MINUTE },
          seven_day: { used: 40, resetsInMs: 3 * DAY },
        },
      },
    });
    const both = account(p, 'both', {
      snapshot: {
        ageMs: MINUTE,
        windows: {
          five_hour: { used: 95, resetsInMs: 90 * MINUTE },
          seven_day: { used: 92, resetsInMs: 2 * DAY },
        },
      },
    });
    // A window that already reset holds the account no more.
    const passed = account(p, 'passed', {
      snapshot: {
        ageMs: MINUTE,
        windows: {
          five_hour: { used: 100, resetsInMs: -MINUTE },
          seven_day: { used: 95, resetsInMs: DAY },
        },
      },
    });
    const now = Date.now();
    // The status line gives whole seconds.
    const near = (value: number | null, ms: number) => {
      expect(value).not.toBeNull();
      expect(value!).toBeGreaterThan(now + ms - 2_000);
      expect(value!).toBeLessThanOrEqual(now + ms + 1_000);
    };
    near(read(one.id, EVERY), 90 * MINUTE);
    near(read(both.id, EVERY), 2 * DAY);
    near(read(passed.id, EVERY), DAY);
  });

  it('knows no reset without a holding window, a report, or with one dated ahead', () => {
    const p = profile();
    const read = resetTimeReader({ accounts, adapters });
    const calm = account(p, 'calm', {
      snapshot: { ageMs: MINUTE, windows: { five_hour: { used: 89, resetsInMs: 60 * MINUTE } } },
    });
    const none = account(p, 'none');
    const ahead = account(p, 'ahead', {
      snapshot: {
        ageMs: -5 * MINUTE,
        windows: { five_hour: { used: 100, resetsInMs: 60 * MINUTE } },
      },
    });
    expect(read(calm.id, EVERY)).toBeNull();
    expect(read(none.id, EVERY)).toBeNull();
    expect(read(ahead.id, EVERY)).toBeNull();
    // An account that cannot be read knows none either.
    expect(read(999_999, EVERY)).toBeNull();
  });

  it('counts only the windows of the session model, and a holding window without a time leaves it unknown', () => {
    const now = Date.now();
    const reset = (minutes: number) => new Date(now + minutes * MINUTE).toISOString();
    const scoped = {
      usageScopes: {
        modelFamily: (model: string) => (model.includes('fable') ? 'fable' : 'haiku'),
        familyLabel: (family: string) => family,
        windowFamily: (key: string) => (key === 'week-fable' ? 'fable' : null),
      },
      liveRateLimits: () => ({
        captured_at: new Date(now).toISOString(),
        windows: [
          { key: 'session', used_percentage: 100, resets_at: reset(30) },
          { key: 'week-fable', used_percentage: 100, resets_at: reset(600) },
        ],
      }),
    } as unknown as Parameters<typeof accountResetTime>[0];
    const someone = {} as Account;
    expect(accountResetTime(scoped, someone, { model: 'haiku', limitModel: null }, now)).toBe(
      now + 30 * MINUTE,
    );
    expect(accountResetTime(scoped, someone, { model: 'fable', limitModel: null }, now)).toBe(
      now + 600 * MINUTE,
    );
    const untimed = {
      ...scoped,
      liveRateLimits: () => ({
        captured_at: new Date(now).toISOString(),
        windows: [
          { key: 'session', used_percentage: 100, resets_at: reset(30) },
          { key: 'week', used_percentage: 95, resets_at: null },
        ],
      }),
    } as unknown as Parameters<typeof accountResetTime>[0];
    expect(accountResetTime(untimed, someone, EVERY, now)).toBeNull();
    // A limit of one model is held by its window, which this report carries.
    expect(accountResetTime(scoped, someone, { model: 'fable', limitModel: 'fable' }, now)).toBe(
      now + 600 * MINUTE,
    );
  });

  it('knows no reset for a limit of one model whose window the status line does not carry (K13 review)', () => {
    const p = profile();
    const read = resetTimeReader({ accounts, adapters });
    // Claude's status line holds only the whole account's windows.
    const busy = account(p, 'busy', {
      snapshot: { ageMs: MINUTE, windows: { five_hour: { used: 95, resetsInMs: 90 * MINUTE } } },
    });
    expect(read(busy.id, { model: 'fable', limitModel: 'Fable' })).toBeNull();
    expect(read(busy.id, { model: null, limitModel: 'Fable' })).toBeNull();
    expect(read(busy.id, { model: 'haiku', limitModel: 'Fable' })).toBeNull();
    // A limit that names no model is the account's: its window's reset counts.
    const reset = read(busy.id, { model: 'fable', limitModel: null });
    expect(reset).not.toBeNull();
    expect(reset!).toBeGreaterThan(Date.now() + 88 * MINUTE);
  });

  it('checks the source at its reset as a candidate is checked: login, usage by model, the recent limit', async () => {
    const p = profile();
    const freed = account(p, 'freed', { usage: ['Current session: 20% used'] });
    const full = account(p, 'full', { usage: ['Current session: 100% used'] });
    const recent = account(p, 'recent', { usage: ['Current session: 92% used'] });
    recordLimit(p, recent, 30 * MINUTE);
    const out = account(p, 'out', { loggedIn: false, usage: ['Current session: 0% used'] });
    const fable = account(p, 'fable', {
      usage: ['Current session: 26% used', 'Current week (Fable): 100% used'],
    });

    expect(await sourceContinueCapacity(deps(), freed.id)).toMatchObject({
      account_id: freed.id,
      outcome: 'eligible',
      remaining_percentage: 80,
    });
    expect((await sourceContinueCapacity(deps(), full.id)).outcome).toBe('exhausted');
    expect((await sourceContinueCapacity(deps(), recent.id)).outcome).toBe('recently_limited');
    expect((await sourceContinueCapacity(deps(), out.id)).outcome).toBe('logged_out');
    expect(
      (await sourceContinueCapacity(deps(), fable.id, { model: 'fable', limitModel: null }))
        .outcome,
    ).toBe('exhausted');
    expect(
      (await sourceContinueCapacity(deps(), fable.id, { model: 'haiku', limitModel: null }))
        .outcome,
    ).toBe('eligible');
    // An account that cannot be read fails closed.
    expect((await sourceContinueCapacity(deps(), 999_999)).outcome).toBe('check_failed');
  });

  /** How many times the fake `claude` was asked for `/usage` on the account. */
  const probes = (target: Account) => calls(target).filter((call) => call.startsWith('-p')).length;

  it('reads usage again at the reset when the kept reading is from before it (K13 review)', async () => {
    const p = profile();
    const source = account(p, 'kept', { usage: ['Current session: 100% used'] });
    expect((await sourceContinueCapacity(deps(), source.id)).outcome).toBe('exhausted');
    // Taken before the reset: the usage reader keeps it for five minutes.
    const reset = Date.now() + 1;
    answers(source.config_dir, { usage: ['Current session: 20% used'] });
    expect((await sourceContinueCapacity(deps(), source.id)).outcome).toBe('exhausted');
    expect(probes(source)).toBe(1);

    const scope = { model: null, limitModel: null, freshAfter: reset };
    expect(await sourceContinueCapacity(deps(), source.id, scope)).toMatchObject({
      outcome: 'eligible',
      remaining_percentage: 80,
    });
    expect(probes(source)).toBe(2);
    // A reading taken after the reset is kept: once only.
    expect((await sourceContinueCapacity(deps(), source.id, scope)).outcome).toBe('eligible');
    expect(probes(source)).toBe(2);
  });

  it('reads usage again at the reset after a failed read kept from before it (K13 review)', async () => {
    const p = profile();
    const source = account(p, 'failed', { usage: [] });
    expect((await sourceContinueCapacity(deps(), source.id)).outcome).toBe('usage_unknown');
    const reset = Date.now() + 1;
    answers(source.config_dir, { usage: ['Current session: 30% used'] });
    const scope = { model: null, limitModel: null, freshAfter: reset };
    expect((await sourceContinueCapacity(deps(), source.id, scope)).outcome).toBe('eligible');
  });

  it('chooses a target by usage read after the reset (K13 review)', async () => {
    const p = profile();
    const source = account(p, 'source', { usage: ['Current session: 100% used'] });
    const other = account(p, 'other', { usage: ['Current session: 100% used'] });
    expect((await selectContinueTarget(deps(), source.id)).target).toBeNull();
    const reset = Date.now() + 1;
    answers(other.config_dir, { usage: ['Current session: 10% used'] });
    expect((await selectContinueTarget(deps(), source.id)).target).toBeNull();
    const chosen = await selectContinueTarget(deps(), source.id, { freshAfter: reset });
    expect(chosen.target).toMatchObject({ account_id: other.id, remaining_percentage: 90 });
  });

  it("names the time zone of the retry, which may not be the viewer's (K13 review)", () => {
    const reset = Date.UTC(2026, 11, 5, 13, 0);
    const now = Date.UTC(2026, 11, 5, 10, 0);
    const at = (zone: string) => tryAgainText(reset, now, zone);
    expect(at('UTC')).toBe('Puddle will try again after the reset at 13:00 UTC.');
    expect(at('Europe/London')).toBe('Puddle will try again after the reset at 13:00 GMT.');
    expect(at('America/New_York')).toBe('Puddle will try again after the reset at 08:00 GMT-5.');
    expect(at('Asia/Kolkata')).toBe('Puddle will try again after the reset at 18:30 GMT+5:30.');
    // Another day where the host is, said with its date.
    expect(tryAgainText(Date.UTC(2026, 11, 6, 2, 0), now, 'UTC')).toBe(
      'Puddle will try again after the reset on 6 Dec at 02:00 UTC.',
    );
  });

  // K26.15: a reset that passed while no daemon ran is said as passed, and
  // the entry is due at once. A reset read as the account was held then.
  it('says a reset that passed while off, and reads a reset as held at the last evidence', () => {
    const now = Date.UTC(2026, 11, 5, 14, 0);
    expect(tryAgainText(Date.UTC(2026, 11, 5, 13, 0), now, 'UTC')).toBe(
      'The reset at 13:00 UTC has passed, so Puddle tries again now.',
    );
    const held = {
      liveRateLimits: () => ({
        captured_at: new Date(now - 90 * MINUTE).toISOString(),
        windows: [
          {
            key: 'session',
            used_percentage: 100,
            resets_at: new Date(now - 60 * MINUTE).toISOString(),
          },
        ],
      }),
    } as unknown as Parameters<typeof accountResetTime>[0];
    const someone = {} as Account;
    expect(accountResetTime(held, someone, EVERY, now)).toBeNull();
    expect(accountResetTime(held, someone, EVERY, now, now - 90 * MINUTE)).toBe(now - 60 * MINUTE);
  });
});
