import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Account } from '@puddle/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KeyedMutex } from '../../src/git/mutex.js';
import { ConversationShare, type ShareSession } from '../../src/sessions/conversation-share.js';
import { removeDirWithin } from '../../src/http/fs-cleanup.js';
import { fixture, waitFor, type Fixture } from '../helpers/daemon-fixtures.js';

// Junction creation refused with a chosen error code, standing in for a busy
// parent or a volume without junction support, neither of which a test can make.
// `refuseAt` refuses only a junction at that exact path, and `renameBusyTo` a
// rename onto that exact path with EBUSY, standing in for a scanner that holds it.
const junctions = vi.hoisted(() => ({
  refuseWith: null as string | null,
  refuseAt: null as string | null,
  renameBusyTo: null as string | null,
}));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const refused = (code: string) => Object.assign(new Error(`${code}: refused`), { code });
  const symlinkSync: typeof actual.symlinkSync = (target, path, type) => {
    if (type === 'junction' && junctions.refuseWith !== null) throw refused(junctions.refuseWith);
    if (type === 'junction' && junctions.refuseAt !== null && String(path) === junctions.refuseAt)
      throw refused('EBUSY');
    return actual.symlinkSync(target, path, type);
  };
  const renameSync: typeof actual.renameSync = (from, to) => {
    if (junctions.renameBusyTo !== null && String(to) === junctions.renameBusyTo)
      throw refused('EBUSY');
    return actual.renameSync(from, to);
  };
  return {
    ...actual,
    symlinkSync,
    renameSync,
    default: { ...actual, symlinkSync, renameSync },
  };
});
afterEach(() => {
  junctions.refuseWith = null;
  junctions.refuseAt = null;
  junctions.renameBusyTo = null;
});

/** Path is a symlink or, on Windows, a junction (regardless of whether its target exists). */
function isSymlink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/** The link/dir entry exists on disk (does not follow the link). */
function lexists(p: string): boolean {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** Hand-craft a conversation store dir + a per-account todo file. */
function writeConv(configDir: string, key: string, ref: string): void {
  const dir = join(configDir, 'projects', key);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${ref}.jsonl`), '{"cwd":"/x"}\n');
  mkdirSync(join(configDir, 'todos'), { recursive: true });
  writeFileSync(join(configDir, 'todos', `${ref}.json`), '[]');
}

/** A second/third account in the fixture's profile for the fake agent. */
function addAccount(f: Fixture, label: string): Account {
  const dir = f.paths.accountConfigDir(f.ids.profile, 'fake', label);
  mkdirSync(dir, { recursive: true });
  return f.stores.accounts.create({
    profile_id: f.ids.profile,
    agent_type: 'fake',
    label,
    config_dir: dir,
    skip_permissions_default: false,
  });
}

/** A real (FK-satisfying) session row, returned as the share manager sees it. */
function makeSession(f: Fixture, accountId: number, ref: string): ShareSession {
  const id = randomUUID();
  f.stores.sessions.create({
    id,
    project_id: f.ids.project,
    account_id: accountId,
    worktree_path: '/tmp/wt',
    base_branch: 'main',
    branch: `b-${id}`,
    separate_branch: true,
    kind: 'agent',
    agent_type: 'fake',
    title: null,
    skip_permissions: false,
  });
  f.stores.sessions.setAgentSessionRef(id, ref);
  return { id, agent_type: 'fake', account_id: accountId, agent_session_ref: ref };
}

function storeRootOf(f: Fixture): string {
  return f.paths.profileSessionsDir(f.ids.profile, 'fake');
}

function cfg(f: Fixture, accountId: number): string {
  return f.stores.accounts.get(accountId).config_dir;
}

/** The fixture's manager, or one forced onto the Windows junction paths. */
function managerFor(f: Fixture, platform: 'native' | 'win32'): ConversationShare {
  if (platform === 'native') return f.share;
  return new ConversationShare({
    accounts: f.stores.accounts,
    adapters: f.adapters,
    paths: f.paths,
    mutex: new KeyedMutex(),
    events: f.stores.events,
    platform: 'win32',
  });
}

// Windows runs the junction paths natively; elsewhere they run on symlinks too
// (Node ignores the junction type off Windows).
const PLATFORMS =
  process.platform === 'win32' ? (['native'] as const) : (['native', 'win32'] as const);

/**
 * Windows only: whether `path` is a directory junction (rather than a directory
 * symlink), by its reparse tag IO_REPARSE_TAG_MOUNT_POINT, which reads the same
 * in every display language.
 */
function isJunction(path: string): boolean {
  try {
    const query = execFileSync('fsutil.exe', ['reparsepoint', 'query', path], {
      encoding: 'utf8',
      windowsHide: true,
    });
    return /\b0xa0000003\b/i.test(query);
  } catch {
    return false; // not a reparse point
  }
}

describe('ConversationShare adoption (live agent)', () => {
  it('drains a status-triggered adoption before shutdown completes', async () => {
    const f = fixture({ share: true });
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = f.share.adoptIfNeeded.bind(f.share);
    const adopt = vi.spyOn(f.share, 'adoptIfNeeded').mockImplementation(async (session) => {
      await blocked;
      return original(session);
    });
    try {
      const session = await f.service.create({
        project_id: f.ids.project,
        account_id: f.ids.account,
        title: 'drain adoption',
      });
      await waitFor(() => f.logs.readTail(session.id, 'agent').includes('READY'));
      await waitFor(() => adopt.mock.calls.length > 0);
      f.service.beginShutdown();
      const drained = vi.fn();
      const drain = f.service.drainObservations().then(drained);
      await Promise.resolve();
      expect(drained).not.toHaveBeenCalled();
      release();
      await drain;
      expect(adopt).toHaveBeenCalledOnce();
      expect(f.stores.events.list(session.id).map((event) => event.type)).toContain(
        'conversation_adopted',
      );
    } finally {
      release();
      f.service.beginShutdown();
      await f.service.drainObservations();
      f.ptys.beginShutdown();
      f.ptys.killAll();
      await waitFor(() => f.ptys.liveCount() === 0);
      await f.ptys.closeTerminalStates();
      f.onboarding.dispose();
      f.logs.closeAll();
      adopt.mockRestore();
    }
  });

  it('moves the conversation dir into the canonical store, symlinks it back, and live writes land in the canonical file', async () => {
    const f = fixture({ share: true });
    const session = await f.service.create({
      project_id: f.ids.project,
      account_id: f.ids.account,
      title: 'adopt',
    });
    const ref = session.agent_session_ref!;
    const storeRoot = storeRootOf(f);
    // Auto-adoption fires on the first waiting_input flip.
    await waitFor(() => existsSync(storeRoot) && readdirSync(storeRoot).length > 0);
    const key = readdirSync(storeRoot)[0];
    const canonical = join(storeRoot, key);
    const jsonl = join(canonical, `${ref}.jsonl`);
    await waitFor(() => isSymlink(join(cfg(f, f.ids.account), 'projects', key)));
    // Windows links with a junction, which needs no privilege.
    if (process.platform === 'win32')
      expect(isJunction(join(cfg(f, f.ids.account), 'projects', key))).toBe(true);
    expect(existsSync(jsonl)).toBe(true);
    expect(f.stores.events.list(session.id).map((e) => e.type)).toContain('conversation_adopted');

    // A continued write by the live agent grows the CANONICAL file (moved inode).
    const before = readFileSync(jsonl, 'utf8').length;
    f.ptys.write(session.id, 'agent', 'GROW-LINE\n');
    await waitFor(() => readFileSync(jsonl, 'utf8').includes('GROW-LINE'));
    expect(readFileSync(jsonl, 'utf8').length).toBeGreaterThan(before);
    await f.service.kill(session.id);
  });
});

describe.each(PLATFORMS)('ConversationShare manager (%s)', (platform) => {
  const share = (f: Fixture) => managerFor(f, platform);
  it('mirrors the adopted conversation into every other account of the profile', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    const b = addAccount(f, 'work');
    writeConv(a.config_dir, 'k1', 'refA');
    const done = await share(f).adoptIfNeeded(makeSession(f, a.id, 'refA'));
    expect(done).toBe(true);

    const canonical = join(storeRootOf(f), 'k1');
    expect(existsSync(join(canonical, 'refA.jsonl'))).toBe(true);
    expect(isSymlink(join(a.config_dir, 'projects', 'k1'))).toBe(true);
    expect(isSymlink(join(b.config_dir, 'projects', 'k1'))).toBe(true);
    expect(f.adapters.get('fake').hasConversation!('refA', b)).toBe(true);
  });

  it('merges without loss when two accounts hold real dirs of the same key', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    const b = addAccount(f, 'work');
    writeConv(a.config_dir, 'k1', 'refA');
    writeConv(b.config_dir, 'k1', 'refB');
    await share(f).adoptIfNeeded(makeSession(f, a.id, 'refA'));
    // B's real dir is folded into canonical during A's adoption; adopting B again is a no-op.
    await share(f).adoptIfNeeded(makeSession(f, b.id, 'refB'));

    const canonical = join(storeRootOf(f), 'k1');
    expect(existsSync(join(canonical, 'refA.jsonl'))).toBe(true);
    expect(existsSync(join(canonical, 'refB.jsonl'))).toBe(true);
    expect(isSymlink(join(a.config_dir, 'projects', 'k1'))).toBe(true);
    expect(isSymlink(join(b.config_dir, 'projects', 'k1'))).toBe(true);
  });

  it('backfills a new account with existing canonical keys, folding in an imported real dir', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    writeConv(a.config_dir, 'k1', 'refA');
    await share(f).adoptIfNeeded(makeSession(f, a.id, 'refA'));
    const canonical = join(storeRootOf(f), 'k1');

    // Plain new account → gets a symlink.
    const c = addAccount(f, 'third');
    await share(f).backfillAccount(c);
    expect(isSymlink(join(c.config_dir, 'projects', 'k1'))).toBe(true);
    expect(f.adapters.get('fake').hasConversation!('refA', c)).toBe(true);

    // Imported account already holding a real dir of the same key → merged in.
    const d = addAccount(f, 'imported');
    writeConv(d.config_dir, 'k1', 'refD');
    await share(f).backfillAccount(d);
    expect(isSymlink(join(d.config_dir, 'projects', 'k1'))).toBe(true);
    expect(existsSync(join(canonical, 'refD.jsonl'))).toBe(true);
    expect(existsSync(join(canonical, 'refA.jsonl'))).toBe(true);
  });

  it('reconcile repairs a deleted symlink and removes links whose canonical dir vanished', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    const b = addAccount(f, 'work');
    writeConv(a.config_dir, 'k1', 'refA');
    await share(f).adoptIfNeeded(makeSession(f, a.id, 'refA'));
    const storeRoot = storeRootOf(f);

    // A deleted mirror link is recreated.
    rmSync(join(b.config_dir, 'projects', 'k1'), { force: true });
    await share(f).reconcile();
    expect(isSymlink(join(b.config_dir, 'projects', 'k1'))).toBe(true);

    // Canonical dir gone → both links are dangling → removed.
    rmSync(join(storeRoot, 'k1'), { recursive: true, force: true });
    await share(f).reconcile();
    expect(lexists(join(a.config_dir, 'projects', 'k1'))).toBe(false);
    expect(lexists(join(b.config_dir, 'projects', 'k1'))).toBe(false);
  });

  it('removeSessionData deletes exactly the session files and drops the dir only when empty', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    const b = addAccount(f, 'work');
    writeConv(a.config_dir, 'k1', 'refA');
    const sA = makeSession(f, a.id, 'refA');
    await share(f).adoptIfNeeded(sA);
    const canonical = join(storeRootOf(f), 'k1');

    // A second conversation shares the same store key.
    writeFileSync(join(canonical, 'refB.jsonl'), '{"cwd":"/x"}\n');
    writeFileSync(join(a.config_dir, 'todos', 'refB.json'), '[]');
    const sB = makeSession(f, a.id, 'refB');

    // Archiving A removes only refA's files; the dir + links survive.
    await share(f).removeSessionData(sA);
    expect(existsSync(join(canonical, 'refA.jsonl'))).toBe(false);
    expect(existsSync(join(a.config_dir, 'todos', 'refA.json'))).toBe(false);
    expect(existsSync(join(canonical, 'refB.jsonl'))).toBe(true);
    expect(isSymlink(join(a.config_dir, 'projects', 'k1'))).toBe(true);
    expect(isSymlink(join(b.config_dir, 'projects', 'k1'))).toBe(true);

    // Archiving B empties the dir → dir and every account's link go.
    await share(f).removeSessionData(sB);
    expect(existsSync(canonical)).toBe(false);
    expect(lexists(join(a.config_dir, 'projects', 'k1'))).toBe(false);
    expect(lexists(join(b.config_dir, 'projects', 'k1'))).toBe(false);
  });

  it('deleting an account leaves the canonical store intact and resolvable by its sibling', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    const b = addAccount(f, 'work');
    writeConv(a.config_dir, 'k1', 'refA');
    const sA = makeSession(f, a.id, 'refA');
    await share(f).adoptIfNeeded(sA);
    const canonical = join(storeRootOf(f), 'k1');

    // Account deletion requires archived sessions, then removes its config dir.
    f.stores.sessions.setStatus(sA.id, 'archived');
    const removed = f.stores.removals.deleteAccount(a.id);
    await removeDirWithin(f.paths.profilesDir, removed.config_dir);

    // The rm -rf of A's config dir unlinks its symlink but never follows it.
    expect(existsSync(join(canonical, 'refA.jsonl'))).toBe(true);
    expect(f.adapters.get('fake').hasConversation!('refA', b)).toBe(true);
  });

  it('adoptIfNeeded is idempotent — a second call records no new event and keeps the symlink', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    writeConv(a.config_dir, 'k1', 'refA');
    const sA = makeSession(f, a.id, 'refA');
    await share(f).adoptIfNeeded(sA);
    const adoptEvents = () =>
      f.stores.events.list(sA.id).filter((e) => e.type === 'conversation_adopted').length;
    expect(adoptEvents()).toBe(1);

    expect(await share(f).adoptIfNeeded(sA)).toBe(true);
    expect(adoptEvents()).toBe(1);
    expect(isSymlink(join(a.config_dir, 'projects', 'k1'))).toBe(true);
  });

  it('holds adoption of the same profile and agent while runUnderStoreLock runs, and no other', async () => {
    const f = fixture({ share: true });
    const manager = share(f);
    const a = f.stores.accounts.get(f.ids.account);
    writeConv(a.config_dir, 'k1', 'refA');
    const session = makeSession(f, a.id, 'refA');
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Another profile's lock does not hold this adoption back.
    const other = manager.runUnderStoreLock('ffffffffff', 'fake', () => held);
    expect(await manager.adoptIfNeeded(session)).toBe(true);
    release();
    await other;

    writeConv(a.config_dir, 'k2', 'refB');
    const second = makeSession(f, a.id, 'refB');
    let release2!: () => void;
    const held2 = new Promise<void>((resolve) => {
      release2 = resolve;
    });
    const locked = manager.runUnderStoreLock(f.ids.profile, 'fake', async () => {
      await held2;
      return 'done';
    });
    let adopted = false;
    const adoption = manager.adoptIfNeeded(second).then((outcome) => {
      adopted = true;
      return outcome;
    });
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(adopted).toBe(false);
    expect(isSymlink(join(a.config_dir, 'projects', 'k2'))).toBe(false);
    release2();
    expect(await locked).toBe('done');
    expect(await adoption).toBe(true);
    expect(isSymlink(join(a.config_dir, 'projects', 'k2'))).toBe(true);
  });
});

/** Write `content` at `<configDir>/projects/<key>/<rel>`, creating parents. */
function writeIn(configDir: string, key: string, rel: string, content: string): void {
  const path = join(configDir, 'projects', key, rel);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
}

describe.each(PLATFORMS)('ConversationShare memory-safe merge (%s)', (platform) => {
  const share = (f: Fixture) => managerFor(f, platform);
  it('merges two real memory/ directories recursively', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    const b = addAccount(f, 'work');
    writeConv(a.config_dir, 'k1', 'refA');
    writeIn(a.config_dir, 'k1', 'memory/from-a.md', 'fact A\n');
    writeConv(b.config_dir, 'k1', 'refB');
    writeIn(b.config_dir, 'k1', 'memory/from-b.md', 'fact B\n');
    writeIn(b.config_dir, 'k1', 'memory/nested/deep.md', 'deep B\n');

    // A adopts first, then B's real dir is folded in while mirroring.
    await share(f).adoptIfNeeded(makeSession(f, a.id, 'refA'));

    const memory = join(storeRootOf(f), 'k1', 'memory');
    expect(readFileSync(join(memory, 'from-a.md'), 'utf8')).toBe('fact A\n');
    expect(readFileSync(join(memory, 'from-b.md'), 'utf8')).toBe('fact B\n');
    expect(readFileSync(join(memory, 'nested', 'deep.md'), 'utf8')).toBe('deep B\n');
    expect(isSymlink(join(b.config_dir, 'projects', 'k1'))).toBe(true);
  });

  it('keeps both files on a conflict, renaming the incoming one with the account label', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    const b = addAccount(f, 'work');
    writeConv(a.config_dir, 'k1', 'refA');
    writeIn(a.config_dir, 'k1', 'memory/MEMORY.md', '- canonical index\n');
    writeIn(a.config_dir, 'k1', 'memory/same.md', 'identical\n');
    writeConv(b.config_dir, 'k1', 'refB');
    writeIn(b.config_dir, 'k1', 'memory/MEMORY.md', '- incoming index\n');
    writeIn(b.config_dir, 'k1', 'memory/same.md', 'identical\n');

    await share(f).adoptIfNeeded(makeSession(f, a.id, 'refA'));

    const memory = join(storeRootOf(f), 'k1', 'memory');
    expect(readFileSync(join(memory, 'MEMORY.md'), 'utf8')).toBe('- canonical index\n');
    expect(readFileSync(join(memory, 'MEMORY.work.md'), 'utf8')).toBe('- incoming index\n');
    // Identical content is one file, not a renamed duplicate.
    expect(readdirSync(memory).sort()).toEqual(['MEMORY.md', 'MEMORY.work.md', 'same.md']);
  });

  it('never overwrites an earlier renamed copy and makes the label safe for a file name', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    writeConv(a.config_dir, 'k1', 'refA');
    writeIn(a.config_dir, 'k1', 'memory/MEMORY.md', 'one\n');
    writeIn(a.config_dir, 'k1', 'memory/MEMORY.a-b.md', 'two\n');
    await share(f).adoptIfNeeded(makeSession(f, a.id, 'refA'));

    const b = addAccount(f, 'a/b');
    writeIn(b.config_dir, 'k1', 'memory/MEMORY.md', 'three\n');
    await share(f).backfillAccount(b);

    const memory = join(storeRootOf(f), 'k1', 'memory');
    expect(readFileSync(join(memory, 'MEMORY.md'), 'utf8')).toBe('one\n');
    expect(readFileSync(join(memory, 'MEMORY.a-b.md'), 'utf8')).toBe('two\n');
    expect(readFileSync(join(memory, 'MEMORY.a-b-2.md'), 'utf8')).toBe('three\n');
  });

  it('merges subagent directories of the same session', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    const b = addAccount(f, 'work');
    writeConv(a.config_dir, 'k1', 'refA');
    writeIn(a.config_dir, 'k1', 'refA/subagents/agent-1.jsonl', '{"a":1}\n');
    writeIn(b.config_dir, 'k1', 'refA/subagents/agent-2.jsonl', '{"b":2}\n');

    await share(f).adoptIfNeeded(makeSession(f, a.id, 'refA'));

    const subagents = join(storeRootOf(f), 'k1', 'refA', 'subagents');
    expect(readdirSync(subagents).sort()).toEqual(['agent-1.jsonl', 'agent-2.jsonl']);
  });

  it('folds a fresh real dir into an existing canonical dir without loss on adoption', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    const b = addAccount(f, 'work');
    writeConv(a.config_dir, 'k1', 'refA');
    writeIn(a.config_dir, 'k1', 'memory/a.md', 'A\n');
    await share(f).adoptIfNeeded(makeSession(f, a.id, 'refA'));

    // B's link went missing and the agent wrote a real dir there again.
    rmSync(join(b.config_dir, 'projects', 'k1'), { force: true });
    writeConv(b.config_dir, 'k1', 'refB');
    writeIn(b.config_dir, 'k1', 'memory/b.md', 'B\n');
    await share(f).adoptIfNeeded(makeSession(f, b.id, 'refB'));

    const canonical = join(storeRootOf(f), 'k1');
    expect(readdirSync(join(canonical, 'memory')).sort()).toEqual(['a.md', 'b.md']);
    expect(existsSync(join(canonical, 'refB.jsonl'))).toBe(true);
    expect(isSymlink(join(b.config_dir, 'projects', 'k1'))).toBe(true);
  });

  it('keeps an incoming entry whose type clashes with the canonical one', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    const b = addAccount(f, 'work');
    writeConv(a.config_dir, 'k1', 'refA');
    writeIn(a.config_dir, 'k1', 'memory', 'a file, not a directory\n');
    writeIn(b.config_dir, 'k1', 'memory/b.md', 'B\n');

    await share(f).adoptIfNeeded(makeSession(f, a.id, 'refA'));

    const canonical = join(storeRootOf(f), 'k1');
    expect(readFileSync(join(canonical, 'memory'), 'utf8')).toBe('a file, not a directory\n');
    expect(readFileSync(join(canonical, 'memory.work', 'b.md'), 'utf8')).toBe('B\n');
  });

  it('keeps the longer file under its name when the incoming one extends the canonical one', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    const b = addAccount(f, 'work');
    writeIn(a.config_dir, 'k1', 'refA.jsonl', '{"n":1}\n');
    writeIn(b.config_dir, 'k1', 'refA.jsonl', '{"n":1}\n{"n":2}\n');

    await share(f).adoptIfNeeded(makeSession(f, a.id, 'refA'));

    const canonical = join(storeRootOf(f), 'k1');
    expect(readFileSync(join(canonical, 'refA.jsonl'), 'utf8')).toBe('{"n":1}\n{"n":2}\n');
    expect(readdirSync(canonical)).toEqual(['refA.jsonl']);
  });

  it('drops an incoming file that is a prefix of the canonical one', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    const b = addAccount(f, 'work');
    writeIn(a.config_dir, 'k1', 'refA.jsonl', '{"n":1}\n{"n":2}\n');
    writeIn(b.config_dir, 'k1', 'refA.jsonl', '{"n":1}\n');

    await share(f).adoptIfNeeded(makeSession(f, a.id, 'refA'));

    const canonical = join(storeRootOf(f), 'k1');
    expect(readFileSync(join(canonical, 'refA.jsonl'), 'utf8')).toBe('{"n":1}\n{"n":2}\n');
    expect(readdirSync(canonical)).toEqual(['refA.jsonl']);
  });

  it('lets the adapter name a conflicting copy', async () => {
    const f = fixture({ share: true });
    const hooks = f.adapters.get('fake').conversationShare!;
    hooks.conflictName = (name, tag, isFile) =>
      isFile && name.endsWith('.jsonl') ? `${name}.${tag}.conflict` : null;
    const a = f.stores.accounts.get(f.ids.account);
    const b = addAccount(f, 'work');
    writeIn(a.config_dir, 'k1', 'refA.jsonl', '{"side":"a"}\n');
    writeIn(a.config_dir, 'k1', 'memory/MEMORY.md', 'one\n');
    writeIn(b.config_dir, 'k1', 'refA.jsonl', '{"side":"b"}\n');
    writeIn(b.config_dir, 'k1', 'memory/MEMORY.md', 'two\n');

    await share(f).adoptIfNeeded(makeSession(f, a.id, 'refA'));

    const canonical = join(storeRootOf(f), 'k1');
    expect(readFileSync(join(canonical, 'refA.jsonl'), 'utf8')).toBe('{"side":"a"}\n');
    expect(readFileSync(join(canonical, 'refA.jsonl.work.conflict'), 'utf8')).toBe(
      '{"side":"b"}\n',
    );
    // A null answer keeps the default name.
    expect(readFileSync(join(canonical, 'memory', 'MEMORY.work.md'), 'utf8')).toBe('two\n');
  });
});

// POSIX only: the staging dir holds a merge that failed. Windows merges in
// place behind a staged junction and retries a refused move instead, and a
// directory's read-only attribute cannot make the merge fail there.
describe.skipIf(process.platform === 'win32')('ConversationShare staged merge', () => {
  it('links an account before merging, and reconcile finishes a merge that failed', async () => {
    if (process.getuid?.() === 0) return; // root ignores the permission used to fail the merge
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    const b = addAccount(f, 'work');
    writeConv(a.config_dir, 'k1', 'refA');
    writeIn(a.config_dir, 'k1', 'memory/a.md', 'A\n');
    await f.share.adoptIfNeeded(makeSession(f, a.id, 'refA'));

    // B's link went missing and the agent wrote a real dir there again, part of
    // which cannot be read, so the merge fails halfway.
    rmSync(join(b.config_dir, 'projects', 'k1'), { force: true });
    writeConv(b.config_dir, 'k1', 'refB');
    writeIn(b.config_dir, 'k1', 'memory/b.md', 'B\n');
    chmodSync(join(b.config_dir, 'projects', 'k1', 'memory'), 0o000);
    try {
      await expect(f.share.adoptIfNeeded(makeSession(f, b.id, 'refB'))).rejects.toThrow();
      // Path based writers already land in the canonical dir.
      expect(isSymlink(join(b.config_dir, 'projects', 'k1'))).toBe(true);
    } finally {
      for (const held of findHeld(f, 'k1/memory')) chmodSync(held, 0o755);
    }

    await f.share.reconcile();
    const canonical = join(storeRootOf(f), 'k1');
    expect(readdirSync(join(canonical, 'memory')).sort()).toEqual(['a.md', 'b.md']);
    expect(existsSync(join(canonical, 'refB.jsonl'))).toBe(true);
    expect(findHeld(f, 'k1')).toEqual([]);
  });
});

/** Directories under the staging area that end in `rel`, for a merge that was interrupted. */
function findHeld(f: Fixture, rel: string): string[] {
  const staging = join(storeRootOf(f), '..', '.merging', 'fake');
  if (!existsSync(staging)) return [];
  return readdirSync(staging)
    .map((held) => join(staging, held, rel))
    .filter((p) => lexists(p));
}

// Directory symlinks need Developer Mode or elevation on Windows.
describe.skipIf(process.platform === 'win32')('ConversationShare merge with symlinks', () => {
  it('keeps one link when both sides link to the same target, leaving the target alone', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    const b = addAccount(f, 'work');
    const outside = join(f.paths.home, 'outside-same');
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'keep.md'), 'outside\n');
    writeConv(a.config_dir, 'k1', 'refA');
    symlinkSync(outside, join(a.config_dir, 'projects', 'k1', 'shared'));
    mkdirSync(join(b.config_dir, 'projects', 'k1'), { recursive: true });
    symlinkSync(outside, join(b.config_dir, 'projects', 'k1', 'shared'));

    await f.share.adoptIfNeeded(makeSession(f, a.id, 'refA'));

    const canonical = join(storeRootOf(f), 'k1');
    expect(readdirSync(canonical).sort()).toEqual(['refA.jsonl', 'shared']);
    expect(readlinkSync(join(canonical, 'shared'))).toBe(outside);
    expect(readdirSync(outside)).toEqual(['keep.md']);
    expect(readFileSync(join(outside, 'keep.md'), 'utf8')).toBe('outside\n');
  });

  it('renames an incoming link with a different target, leaving both targets alone', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    const b = addAccount(f, 'work');
    const first = join(f.paths.home, 'outside-1');
    const second = join(f.paths.home, 'outside-2');
    for (const dir of [first, second]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'keep.md'), `${dir}\n`);
    }
    writeConv(a.config_dir, 'k1', 'refA');
    symlinkSync(first, join(a.config_dir, 'projects', 'k1', 'shared'));
    mkdirSync(join(b.config_dir, 'projects', 'k1'), { recursive: true });
    symlinkSync(second, join(b.config_dir, 'projects', 'k1', 'shared'));

    await f.share.adoptIfNeeded(makeSession(f, a.id, 'refA'));

    const canonical = join(storeRootOf(f), 'k1');
    expect(readlinkSync(join(canonical, 'shared'))).toBe(first);
    expect(readlinkSync(join(canonical, 'shared.work'))).toBe(second);
    for (const dir of [first, second]) {
      expect(readdirSync(dir)).toEqual(['keep.md']);
      expect(readFileSync(join(dir, 'keep.md'), 'utf8')).toBe(`${dir}\n`);
    }
  });

  it('renames an incoming link to an outside directory instead of merging through it', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    const b = addAccount(f, 'work');
    const outside = join(f.paths.home, 'outside-dir');
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'secret.md'), 'outside\n');
    writeConv(a.config_dir, 'k1', 'refA');
    writeIn(a.config_dir, 'k1', 'memory/a.md', 'A\n');
    mkdirSync(join(b.config_dir, 'projects', 'k1'), { recursive: true });
    symlinkSync(outside, join(b.config_dir, 'projects', 'k1', 'memory'));

    await f.share.adoptIfNeeded(makeSession(f, a.id, 'refA'));

    const canonical = join(storeRootOf(f), 'k1');
    expect(readdirSync(join(canonical, 'memory'))).toEqual(['a.md']);
    expect(isSymlink(join(canonical, 'memory.work'))).toBe(true);
    expect(readlinkSync(join(canonical, 'memory.work'))).toBe(outside);
    expect(readdirSync(outside)).toEqual(['secret.md']);
    expect(readFileSync(join(outside, 'secret.md'), 'utf8')).toBe('outside\n');
  });
});

describe('ConversationShare on Windows', () => {
  it('removes a staged junction a crash left behind', async () => {
    const f = fixture({ share: true });
    const manager = managerFor(f, 'win32');
    const a = f.stores.accounts.get(f.ids.account);
    writeConv(a.config_dir, 'k1', 'refA');
    await manager.adoptIfNeeded(makeSession(f, a.id, 'refA'));
    const staged = join(a.config_dir, 'projects', '.k1.puddle-link-0123abcd');
    symlinkSync(join(storeRootOf(f), 'k1'), staged, 'junction');
    await manager.reconcile();
    expect(lexists(staged)).toBe(false);
    expect(isSymlink(join(a.config_dir, 'projects', 'k1'))).toBe(true);
    expect(existsSync(join(storeRootOf(f), 'k1', 'refA.jsonl'))).toBe(true);
  });

  it.runIf(process.platform === 'win32')(
    'deletes an account through its junction without touching the canonical store',
    async () => {
      const f = fixture({ share: true });
      const a = f.stores.accounts.get(f.ids.account);
      const b = addAccount(f, 'work');
      writeConv(a.config_dir, 'k1', 'refA');
      const sA = makeSession(f, a.id, 'refA');
      await f.share.adoptIfNeeded(sA);
      const canonical = join(storeRootOf(f), 'k1');
      expect(isJunction(join(a.config_dir, 'projects', 'k1'))).toBe(true);
      expect(isJunction(join(b.config_dir, 'projects', 'k1'))).toBe(true);

      // Removing the junction itself, recursively, leaves its target whole.
      rmSync(join(b.config_dir, 'projects', 'k1'), { recursive: true, force: true });
      expect(lexists(join(b.config_dir, 'projects', 'k1'))).toBe(false);
      expect(existsSync(join(canonical, 'refA.jsonl'))).toBe(true);

      f.stores.sessions.setStatus(sA.id, 'archived');
      const removed = f.stores.removals.deleteAccount(a.id);
      await removeDirWithin(f.paths.profilesDir, removed.config_dir);
      expect(existsSync(removed.config_dir)).toBe(false);
      expect(existsSync(join(canonical, 'refA.jsonl'))).toBe(true);
    },
  );

  it.runIf(process.platform === 'win32')(
    'leaves a store dir a live agent holds open in place and adopts it once released',
    async () => {
      const f = fixture({ share: true });
      const a = f.stores.accounts.get(f.ids.account);
      writeConv(a.config_dir, 'k1', 'refA');
      const session = makeSession(f, a.id, 'refA');
      const projects = join(a.config_dir, 'projects');
      const held = openSync(join(projects, 'k1', 'refA.jsonl'), 'a');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        expect(await f.share.adoptIfNeeded(session)).toBe(false);
        expect(isSymlink(join(projects, 'k1'))).toBe(false);
        expect(readdirSync(projects)).toEqual(['k1']); // no staged junction left behind
        expect(readdirSync(join(projects, 'k1'))).toEqual(['refA.jsonl']);
        expect(existsSync(join(storeRootOf(f), 'k1'))).toBe(false);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('is in use'));
      } finally {
        closeSync(held);
        warn.mockRestore();
      }
      expect(await f.share.adoptIfNeeded(session)).toBe(true);
      expect(isSymlink(join(projects, 'k1'))).toBe(true);
      expect(existsSync(join(storeRootOf(f), 'k1', 'refA.jsonl'))).toBe(true);
    },
  );

  // A volume without junction support refuses with a code such as EINVAL; this
  // machine has none to test against, so the refusal is injected.
  it.each(['EINVAL', 'ENOTSUP', 'EXDEV'])(
    'keeps sharing off, without moving anything, where the volume refuses a junction (%s)',
    async (code) => {
      const f = fixture({ share: true });
      const manager = managerFor(f, 'win32');
      const a = f.stores.accounts.get(f.ids.account);
      writeConv(a.config_dir, 'k1', 'refA');
      const projects = join(a.config_dir, 'projects');
      junctions.refuseWith = code;
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        expect(await manager.adoptIfNeeded(makeSession(f, a.id, 'refA'))).toBe(true);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('cannot create a junction'));
      } finally {
        warn.mockRestore();
      }
      expect(isSymlink(join(projects, 'k1'))).toBe(false);
      expect(readdirSync(projects)).toEqual(['k1']);
      expect(existsSync(join(projects, 'k1', 'refA.jsonl'))).toBe(true);
      expect(existsSync(join(storeRootOf(f), 'k1'))).toBe(false);
    },
  );

  // An antivirus scanner or indexer holding the parent refuses for a while; the
  // dir stays as it was and a later adoption links it.
  it.each(['EBUSY', 'EPERM', 'EACCES'])(
    'retries a junction refused while the parent is busy (%s) and links it later',
    async (code) => {
      const f = fixture({ share: true });
      const manager = managerFor(f, 'win32');
      const a = f.stores.accounts.get(f.ids.account);
      writeConv(a.config_dir, 'k1', 'refA');
      const session = makeSession(f, a.id, 'refA');
      const projects = join(a.config_dir, 'projects');
      junctions.refuseWith = code;
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        expect(await manager.adoptIfNeeded(session)).toBe(false);
        expect(await manager.adoptIfNeeded(session)).toBe(false);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('adoption will retry'));
      } finally {
        warn.mockRestore();
      }
      expect(isSymlink(join(projects, 'k1'))).toBe(false);
      expect(readdirSync(projects)).toEqual(['k1']);
      expect(existsSync(join(storeRootOf(f), 'k1'))).toBe(false);
      junctions.refuseWith = null;
      expect(await manager.adoptIfNeeded(session)).toBe(true);
      expect(isSymlink(join(projects, 'k1'))).toBe(true);
      expect(existsSync(join(storeRootOf(f), 'k1', 'refA.jsonl'))).toBe(true);
    },
  );

  describe('before and during an account switch', () => {
    /** Every entry of `dir`, or none when it does not exist. */
    const entries = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : []);

    it('proves both accounts can take a junction and leaves nothing behind', async () => {
      const f = fixture({ share: true });
      const manager = managerFor(f, 'win32');
      const a = f.stores.accounts.get(f.ids.account);
      const b = addAccount(f, 'work');
      writeConv(a.config_dir, 'k1', 'refA');
      const session = makeSession(f, a.id, 'refA');
      const before = [entries(join(a.config_dir, 'projects')), entries(b.config_dir)];
      expect(await manager.probeLinks(session, b)).toBe('linked');
      // The probe runs only in each store parent, where reconcile sweeps any
      // staged link a crash leaves. The target's is created empty, as its
      // first adoption would.
      expect(entries(join(a.config_dir, 'projects'))).toEqual(before[0]);
      expect(entries(b.config_dir)).toEqual([...before[1]!, 'projects'].sort());
      expect(entries(join(b.config_dir, 'projects'))).toEqual([]);
    });

    it('refuses to probe in a config dir Puddle did not create', async () => {
      const f = fixture({ share: true });
      const manager = managerFor(f, 'win32');
      const a = f.stores.accounts.get(f.ids.account);
      writeConv(a.config_dir, 'k1', 'refA');
      const session = makeSession(f, a.id, 'refA');
      // A hand-edited row aimed at a folder outside the profiles directory.
      const foreign = join(f.paths.profilesDir, '..', 'foreign-config');
      mkdirSync(foreign, { recursive: true });
      const b = f.stores.accounts.create({
        profile_id: f.ids.profile,
        agent_type: 'fake',
        label: 'foreign',
        config_dir: foreign,
        skip_permissions_default: false,
      });
      expect(await manager.probeLinks(session, b)).toBe('unlinkable');
      expect(entries(foreign)).toEqual([]);
    });

    it('refuses to probe through a store parent that is itself a link', async () => {
      const f = fixture({ share: true });
      const manager = managerFor(f, 'win32');
      const a = f.stores.accounts.get(f.ids.account);
      const b = addAccount(f, 'work');
      writeConv(a.config_dir, 'k1', 'refA');
      const session = makeSession(f, a.id, 'refA');
      const elsewhere = join(f.paths.profilesDir, '..', 'elsewhere');
      mkdirSync(elsewhere, { recursive: true });
      symlinkSync(elsewhere, join(b.config_dir, 'projects'), 'junction');
      expect(await manager.probeLinks(session, b)).toBe('unlinkable');
      expect(entries(elsewhere)).toEqual([]);
    });

    it('sweeps a probe link a crash left in a store parent', async () => {
      const f = fixture({ share: true });
      const manager = managerFor(f, 'win32');
      const a = f.stores.accounts.get(f.ids.account);
      writeConv(a.config_dir, 'k1', 'refA');
      const leftover = join(a.config_dir, 'projects', '.puddle-probe.puddle-link-0123abcd');
      mkdirSync(storeRootOf(f), { recursive: true });
      symlinkSync(storeRootOf(f), leftover, 'junction');
      await manager.reconcile();
      expect(lexists(leftover)).toBe(false);
    });

    it.each([
      ['EINVAL', 'unlinkable'],
      ['EXDEV', 'unlinkable'],
      ['EBUSY', 'busy'],
      ['EPERM', 'busy'],
    ] as const)('answers a probe refused with %s as %s', async (code, outcome) => {
      const f = fixture({ share: true });
      const manager = managerFor(f, 'win32');
      const a = f.stores.accounts.get(f.ids.account);
      const b = addAccount(f, 'work');
      writeConv(a.config_dir, 'k1', 'refA');
      const session = makeSession(f, a.id, 'refA');
      junctions.refuseWith = code;
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        expect(await manager.probeLinks(session, b)).toBe(outcome);
      } finally {
        warn.mockRestore();
      }
      expect(entries(join(a.config_dir, 'projects'))).toEqual(['k1']);
      expect(entries(b.config_dir)).toEqual([]);
    });

    it('adopts into the target and says when the target sees the conversation', async () => {
      const f = fixture({ share: true });
      const manager = managerFor(f, 'win32');
      const a = f.stores.accounts.get(f.ids.account);
      const b = addAccount(f, 'work');
      writeConv(a.config_dir, 'k1', 'refA');
      const session = makeSession(f, a.id, 'refA');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        junctions.refuseWith = 'EBUSY';
        expect(await manager.adoptInto(session, b)).toBe('busy');
        expect(isSymlink(join(a.config_dir, 'projects', 'k1'))).toBe(false);
        junctions.refuseWith = null;
        expect(await manager.adoptInto(session, b)).toBe('linked');
      } finally {
        warn.mockRestore();
      }
      expect(existsSync(join(b.config_dir, 'projects', 'k1', 'refA.jsonl'))).toBe(true);
      expect(existsSync(join(storeRootOf(f), 'k1', 'refA.jsonl'))).toBe(true);
    });

    it('links the target again when the source was adopted earlier', async () => {
      const f = fixture({ share: true });
      const manager = managerFor(f, 'win32');
      const a = f.stores.accounts.get(f.ids.account);
      const b = addAccount(f, 'work');
      writeConv(a.config_dir, 'k1', 'refA');
      const session = makeSession(f, a.id, 'refA');
      expect(await manager.adoptIfNeeded(session)).toBe(true);
      // The target's link went missing, as when its mirror was refused earlier.
      rmSync(join(b.config_dir, 'projects', 'k1'), { force: true });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        junctions.refuseWith = 'EACCES';
        expect(await manager.adoptInto(session, b)).toBe('busy');
        junctions.refuseWith = null;
        expect(await manager.adoptInto(session, b)).toBe('linked');
      } finally {
        warn.mockRestore();
      }
      expect(existsSync(join(b.config_dir, 'projects', 'k1', 'refA.jsonl'))).toBe(true);
    });

    it('answers absent when the conversation is not on disk', async () => {
      const f = fixture({ share: true });
      const manager = managerFor(f, 'win32');
      const a = f.stores.accounts.get(f.ids.account);
      const b = addAccount(f, 'work');
      expect(await manager.adoptInto(makeSession(f, a.id, 'refA'), b)).toBe('absent');
      expect(entries(b.config_dir)).toEqual([]);
    });

    it('links the moved store in place when it cannot be put back', async () => {
      const f = fixture({ share: true });
      const manager = managerFor(f, 'win32');
      const a = f.stores.accounts.get(f.ids.account);
      const b = addAccount(f, 'work');
      writeConv(a.config_dir, 'k1', 'refA');
      const session = makeSession(f, a.id, 'refA');
      const dir = join(a.config_dir, 'projects', 'k1');
      // The store moved to canonical, then both the staged link and the way
      // back are refused onto its old name.
      junctions.renameBusyTo = dir;
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        expect(await manager.adoptInto(session, b)).toBe('linked');
      } finally {
        warn.mockRestore();
      }
      expect(isSymlink(dir)).toBe(true);
      expect(existsSync(join(dir, 'refA.jsonl'))).toBe(true);
      expect(existsSync(join(b.config_dir, 'projects', 'k1', 'refA.jsonl'))).toBe(true);
      expect(entries(join(a.config_dir, 'projects'))).toEqual(['k1']);
    });

    it('loses nothing and leaves no staged link when the moved store cannot be linked at all', async () => {
      const f = fixture({ share: true });
      const manager = managerFor(f, 'win32');
      const a = f.stores.accounts.get(f.ids.account);
      const b = addAccount(f, 'work');
      writeConv(a.config_dir, 'k1', 'refA');
      const session = makeSession(f, a.id, 'refA');
      const dir = join(a.config_dir, 'projects', 'k1');
      junctions.renameBusyTo = dir;
      junctions.refuseAt = dir;
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        expect(await manager.adoptInto(session, b)).toBe('busy');
      } finally {
        warn.mockRestore();
      }
      expect(entries(join(a.config_dir, 'projects'))).toEqual([]);
      expect(existsSync(join(storeRootOf(f), 'k1', 'refA.jsonl'))).toBe(true);
      // A switch relinks the account before it resumes there.
      junctions.renameBusyTo = null;
      junctions.refuseAt = null;
      await manager.backfillAccount(a);
      expect(existsSync(join(dir, 'refA.jsonl'))).toBe(true);
    });
  });

  // POSIX only: a read-only parent refuses the staged link with EACCES, which is
  // retried like any access refusal. Windows ignores a directory's read-only attribute.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'retries, without moving anything, where the parent refuses the link (POSIX stand-in)',
    async () => {
      const f = fixture({ share: true });
      const manager = managerFor(f, 'win32');
      const a = f.stores.accounts.get(f.ids.account);
      writeConv(a.config_dir, 'k1', 'refA');
      const session = makeSession(f, a.id, 'refA');
      const projects = join(a.config_dir, 'projects');
      chmodSync(projects, 0o555);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        expect(await manager.adoptIfNeeded(session)).toBe(false);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('adoption will retry'));
      } finally {
        chmodSync(projects, 0o755);
        warn.mockRestore();
      }
      expect(isSymlink(join(projects, 'k1'))).toBe(false);
      expect(existsSync(join(projects, 'k1', 'refA.jsonl'))).toBe(true);
      expect(existsSync(join(storeRootOf(f), 'k1'))).toBe(false);
      expect(await manager.adoptIfNeeded(session)).toBe(true);
      expect(isSymlink(join(projects, 'k1'))).toBe(true);
    },
  );
});
