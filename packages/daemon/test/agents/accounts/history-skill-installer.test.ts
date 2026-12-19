import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from '@puddle/shared';
import {
  HistorySkillEndingError,
  HistorySkillInstaller,
} from '../../../src/agents/accounts/history-skill-installer.js';
import type {
  AgentAdapter,
  HistorySkillContext,
  HistorySkillOutcome,
  HistorySkillState,
} from '../../../src/agents/adapter.js';
import { AdapterRegistry } from '../../../src/agents/registry.js';
import { openDatabase, type Db } from '../../../src/db/db.js';
import { AccountStore } from '../../../src/db/stores/accounts.js';
import { ProfileStore } from '../../../src/db/stores/profiles.js';
import { RemovalStore } from '../../../src/db/stores/removals.js';
import { KeyedMutex } from '../../../src/git/mutex.js';
import { ensureHome, resolvePaths, type PuddlePaths } from '../../../src/paths.js';
import { fakeAdapter } from '../../helpers/daemon-fixtures.js';

/**
 * The agent-neutral history skill installer (memory and history M14a): one
 * lock per account, the setting read inside it, the owned-folder check before
 * the hook, profile ending, and a hook that never fails the caller.
 */

interface Deferred {
  promise: Promise<void>;
  open: () => void;
}
const deferred = (): Deferred => {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
};
/** Lets queued promise callbacks and the lock's hand-offs run. */
const turns = async (count = 10) => {
  for (let n = 0; n < count; n++) await new Promise((resolve) => setImmediate(resolve));
};

let root: string;
let paths: PuddlePaths;
let db: Db;
let accounts: AccountStore;
let profiles: ProfileStore;
let profileId: string;
let lines: string[];
/** Each hook call: account id, setting value, context. */
let hookCalls: Array<[number, boolean, HistorySkillContext | undefined]>;
let hold: Map<number, Deferred>;
let answer: (account: Account) => HistorySkillOutcome | Promise<HistorySkillOutcome>;
let enabled: boolean;
let installer: HistorySkillInstaller;

const outcome = (state: HistorySkillState, extra: Partial<HistorySkillOutcome> = {}) => ({
  state,
  shared: 'off' as const,
  logDetail: null,
  ...extra,
});

function skilled(): AgentAdapter {
  return {
    ...fakeAdapter(),
    id: 'skilled',
    declaresHistorySkill: true,
    reconcileHistorySkill: vi.fn(
      async (account: Account, value: boolean, context?: HistorySkillContext) => {
        hookCalls.push([account.id, value, context]);
        const gate = hold.get(account.id);
        if (gate) await gate.promise;
        return answer(account);
      },
    ),
  };
}

function build(sharedOn = () => false) {
  const adapters = new AdapterRegistry([skilled(), fakeAdapter()]);
  installer = new HistorySkillInstaller({
    accounts,
    adapters,
    profiles,
    paths,
    sharedConfig: { isEnabled: sharedOn },
    mutex: new KeyedMutex(),
    log: (line) => lines.push(line),
  });
  return adapters;
}

function account(label: string, agentType = 'skilled', profile = profileId, owned = true): Account {
  const dir = owned
    ? paths.accountConfigDir(profile, agentType, label)
    : join(root, 'outside', label);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return accounts.create({
    profile_id: profile,
    agent_type: agentType,
    label,
    config_dir: dir,
    skip_permissions_default: false,
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'puddle-history-skill-installer-'));
  paths = resolvePaths(join(root, 'puddle'));
  ensureHome(paths);
  db = openDatabase(paths.dbFile);
  accounts = new AccountStore(db);
  profiles = new ProfileStore(db);
  profileId = profiles.create({ name: 'main', branch_prefix: '' }).id;
  lines = [];
  hookCalls = [];
  hold = new Map();
  enabled = true;
  answer = () => outcome(enabled ? 'installed' : 'off');
  build();
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

describe('HistorySkillInstaller.account', () => {
  it('never calls an adapter without the hook and logs nothing, even with no folder', async () => {
    const plain = account('plain', 'fake');
    rmSync(plain.config_dir, { recursive: true });
    await installer.account(plain);
    await installer.account(plain, { beforeLaunch: true });
    expect(hookCalls).toEqual([]);
    expect(lines).toEqual([]);
  });

  it('refuses a folder outside the profiles folder before the hook, with one log line', async () => {
    const outside = account('outside', 'skilled', profileId, false);
    await installer.account(outside);
    expect(hookCalls).toEqual([]);
    expect(lines).toEqual([
      expect.stringMatching(
        new RegExp(`^account ${outside.id}: history skill not updated: refusing `),
      ),
    ]);
    const report = await installer.inspectProfile(profileId);
    expect(report.accounts.map((entry) => entry.state)).toEqual(['foreign']);
    expect(hookCalls).toEqual([]);
  });

  it('reads the setting inside the lock, so the value stored last decides', async () => {
    const work = account('work');
    const gate = deferred();
    hold.set(work.id, gate);
    const first = installer.account(work);
    await turns();
    const second = installer.account(work);
    profiles.patchSettings(profileId, { historySkill: false });
    hold.delete(work.id);
    gate.open();
    await Promise.all([first, second]);
    expect(hookCalls.map(([, value]) => value)).toEqual([true, false]);
  });

  it('reads a setting that cannot be read as off', async () => {
    const work = account('work');
    vi.spyOn(profiles, 'getSettings').mockImplementation(() => {
      throw new Error('unreadable');
    });
    await installer.account(work);
    expect(hookCalls.map(([, value]) => value)).toEqual([false]);
  });

  it('never runs two calls for one account at once, and two accounts never wait for each other', async () => {
    const work = account('work');
    const other = account('other');
    const gate = deferred();
    hold.set(work.id, gate);
    const first = installer.account(work);
    const second = installer.account(work);
    const third = installer.account(other);
    await third;
    await turns();
    expect(hookCalls.map(([id]) => id)).toEqual([work.id, other.id]);
    hold.delete(work.id);
    gate.open();
    await Promise.all([first, second]);
    expect(hookCalls.map(([id]) => id)).toEqual([work.id, other.id, work.id]);
  });

  it('passes apply contexts, with beforeLaunch only when asked', async () => {
    const work = account('work');
    await installer.account(work);
    await installer.account(work, { beforeLaunch: true });
    expect(hookCalls.map(([, , context]) => context)).toEqual([
      { inspect: false, sharedDir: null, beforeLaunch: false },
      { inspect: false, sharedDir: null, beforeLaunch: true },
    ]);
  });

  it('logs one line for a hook that rejects or returns failed, and resolves', async () => {
    const work = account('work');
    answer = () => {
      throw new Error('synthetic hook failure');
    };
    await expect(installer.account(work)).resolves.toBeUndefined();
    answer = () => outcome('failed', { logDetail: 'skills/puddle-history: EIO' });
    await expect(installer.account(work)).resolves.toBeUndefined();
    expect(lines).toEqual([
      `account ${work.id}: history skill not updated: synthetic hook failure`,
      `account ${work.id}: history skill not updated: skills/puddle-history: EIO`,
    ]);
  });

  it('logs nothing for edited, owner_skill or installed', async () => {
    const work = account('work');
    for (const state of ['edited', 'owner_skill', 'installed'] as const) {
      answer = () => outcome(state);
      await installer.account(work);
    }
    expect(hookCalls).toHaveLength(3);
    expect(lines).toEqual([]);
  });
});

describe('HistorySkillInstaller.settled', () => {
  it('resolves only after a held run, and a run queued after the row was deleted never calls the hook', async () => {
    const work = account('work');
    const gate = deferred();
    hold.set(work.id, gate);
    const running = installer.account(work);
    await turns();
    const queued = installer.account(work);
    let settled = false;
    const waiting = installer.settled(work.id).then(() => (settled = true));
    new RemovalStore(db).deleteAccount(work.id);
    await turns();
    expect(settled).toBe(false);
    gate.open();
    await Promise.all([running, queued, waiting]);
    expect(settled).toBe(true);
    expect(hookCalls).toHaveLength(1);
  });

  it('skips a run for an id reused by a newer account', async () => {
    const work = account('work');
    const stale = { ...work, created_at: '2000-01-01T00:00:00.000Z' };
    await installer.account(stale);
    expect(hookCalls).toEqual([]);
  });
});

describe('HistorySkillInstaller.endProfile', () => {
  it('waits for a held run, then refuses runs and inspections of that profile until released', async () => {
    const work = account('work');
    const otherProfile = profiles.create({ name: 'other', branch_prefix: '' }).id;
    const elsewhere = account('elsewhere', 'skilled', otherProfile);
    const gate = deferred();
    hold.set(work.id, gate);
    const running = installer.account(work);
    await turns();
    let ended = false;
    const ending = installer.endProfile(profileId).then((release) => {
      ended = true;
      return release;
    });
    await turns();
    expect(ended).toBe(false);
    hold.delete(work.id);
    gate.open();
    await running;
    const release = await ending;
    expect(ended).toBe(true);
    const calls = hookCalls.length;
    await installer.account(work);
    expect(hookCalls).toHaveLength(calls);
    await expect(installer.inspectProfile(profileId)).rejects.toBeInstanceOf(
      HistorySkillEndingError,
    );
    await installer.account(elsewhere);
    expect(hookCalls).toHaveLength(calls + 1);
    expect((await installer.inspectProfile(otherProfile)).accounts).toHaveLength(1);
    release();
    await installer.account(work);
    expect(hookCalls).toHaveLength(calls + 3);
    expect((await installer.inspectProfile(profileId)).accounts).toHaveLength(1);
  });
});

describe('HistorySkillInstaller.profileChanged', () => {
  it('runs each account with the hook once, in list order, one at a time', async () => {
    const first = account('first');
    account('plain', 'fake');
    const second = account('second');
    const gate = deferred();
    hold.set(first.id, gate);
    let done = false;
    const changed = installer.profileChanged(profileId).then(() => (done = true));
    await turns();
    expect(hookCalls.map(([id]) => id)).toEqual([first.id]);
    gate.open();
    await changed;
    expect(done).toBe(true);
    expect(hookCalls.map(([id]) => id)).toEqual([first.id, second.id]);
  });
});

describe('HistorySkillInstaller.inspectProfile', () => {
  it('inspects in list order with the shared folder only while shared config is on', async () => {
    const first = account('first');
    const second = account('second');
    answer = (target) =>
      outcome(target.id === first.id ? 'installed' : 'edited', { shared: 'conflict' });
    let sharedOn = true;
    build(() => sharedOn);
    const report = await installer.inspectProfile(profileId);
    expect(report).toEqual({
      enabled: true,
      accounts: [
        { account: accounts.get(first.id), state: 'installed' },
        { account: accounts.get(second.id), state: 'edited' },
      ],
      shared: 'conflict',
      limited: false,
    });
    const sharedDir = paths.profileSharedDir(profileId, 'skilled');
    expect(hookCalls.map(([, , context]) => context)).toEqual([
      { inspect: true, sharedDir, beforeLaunch: false },
      { inspect: true, sharedDir, beforeLaunch: false },
    ]);
    sharedOn = false;
    profiles.patchSettings(profileId, { historySkill: false });
    hookCalls = [];
    const off = await installer.inspectProfile(profileId);
    expect(off.enabled).toBe(false);
    expect(hookCalls.map(([, value, context]) => [value, context?.sharedDir])).toEqual([
      [false, null],
      [false, null],
    ]);
    expect(lines).toEqual([]);
  });

  it('takes the shared result from the first account the hook answered', async () => {
    account('outside', 'skilled', profileId, false);
    account('inside');
    answer = () => outcome('installed', { shared: 'clear' });
    const report = await installer.inspectProfile(profileId);
    expect(report.accounts.map((entry) => entry.state)).toEqual(['foreign', 'installed']);
    expect(report.shared).toBe('clear');
  });

  it('reports shared off when every account is foreign, and failed for a hook that throws', async () => {
    account('outside', 'skilled', profileId, false);
    expect((await installer.inspectProfile(profileId)).shared).toBe('off');
    account('inside');
    answer = () => {
      throw new Error('synthetic');
    };
    const report = await installer.inspectProfile(profileId);
    expect(report.accounts.map((entry) => entry.state)).toEqual(['foreign', 'failed']);
    expect(report.shared).toBe('off');
    expect(lines).toEqual([]);
  });

  it('stops after the limit of accounts with the hook, and refuses a limit that is not a positive integer', async () => {
    account('one');
    account('plain', 'fake');
    account('two');
    account('three');
    const report = await installer.inspectProfile(profileId, { limit: 2 });
    expect(report.accounts).toHaveLength(2);
    expect(report.limited).toBe(true);
    expect(hookCalls).toHaveLength(2);
    expect((await installer.inspectProfile(profileId, { limit: 3 })).limited).toBe(false);
    expect((await installer.inspectProfile(profileId)).limited).toBe(false);
    for (const limit of [0, -1, 1.5, Number.NaN])
      await expect(installer.inspectProfile(profileId, { limit })).rejects.toBeInstanceOf(
        TypeError,
      );
  });

  it('says it stopped at the limit even when an account deleted during the read gave no result', async () => {
    const one = account('one');
    const two = account('two');
    account('three');
    const gate = deferred();
    hold.set(one.id, gate);
    const reading = installer.inspectProfile(profileId, { limit: 2 });
    await turns();
    expect(hookCalls.map(([id]) => id)).toEqual([one.id]);
    new RemovalStore(db).deleteAccount(two.id);
    gate.open();
    const report = await reading;
    expect(report.accounts.map((entry) => entry.account.id)).toEqual([one.id]);
    expect(report.limited).toBe(true);
  });
});
