import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Account } from '@puddle/shared';
import { describe, expect, it, vi } from 'vitest';
import type { ShareSession } from '../../src/sessions/conversation-share.js';
import { removeDirWithin } from '../../src/http/fs-cleanup.js';
import { fixture, waitFor, type Fixture } from '../helpers/daemon-fixtures.js';

/** Path is a symlink (regardless of whether its target exists). */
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

describe('ConversationShare manager', () => {
  it('mirrors the adopted conversation into every other account of the profile', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    const b = addAccount(f, 'work');
    writeConv(a.config_dir, 'k1', 'refA');
    const done = await f.share.adoptIfNeeded(makeSession(f, a.id, 'refA'));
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
    await f.share.adoptIfNeeded(makeSession(f, a.id, 'refA'));
    // B's real dir is folded into canonical during A's adoption; adopting B again is a no-op.
    await f.share.adoptIfNeeded(makeSession(f, b.id, 'refB'));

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
    await f.share.adoptIfNeeded(makeSession(f, a.id, 'refA'));
    const canonical = join(storeRootOf(f), 'k1');

    // Plain new account → gets a symlink.
    const c = addAccount(f, 'third');
    await f.share.backfillAccount(c);
    expect(isSymlink(join(c.config_dir, 'projects', 'k1'))).toBe(true);
    expect(f.adapters.get('fake').hasConversation!('refA', c)).toBe(true);

    // Imported account already holding a real dir of the same key → merged in.
    const d = addAccount(f, 'imported');
    writeConv(d.config_dir, 'k1', 'refD');
    await f.share.backfillAccount(d);
    expect(isSymlink(join(d.config_dir, 'projects', 'k1'))).toBe(true);
    expect(existsSync(join(canonical, 'refD.jsonl'))).toBe(true);
    expect(existsSync(join(canonical, 'refA.jsonl'))).toBe(true);
  });

  it('reconcile repairs a deleted symlink and removes links whose canonical dir vanished', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    const b = addAccount(f, 'work');
    writeConv(a.config_dir, 'k1', 'refA');
    await f.share.adoptIfNeeded(makeSession(f, a.id, 'refA'));
    const storeRoot = storeRootOf(f);

    // A deleted mirror link is recreated.
    rmSync(join(b.config_dir, 'projects', 'k1'), { force: true });
    await f.share.reconcile();
    expect(isSymlink(join(b.config_dir, 'projects', 'k1'))).toBe(true);

    // Canonical dir gone → both links are dangling → removed.
    rmSync(join(storeRoot, 'k1'), { recursive: true, force: true });
    await f.share.reconcile();
    expect(lexists(join(a.config_dir, 'projects', 'k1'))).toBe(false);
    expect(lexists(join(b.config_dir, 'projects', 'k1'))).toBe(false);
  });

  it('removeSessionData deletes exactly the session files and drops the dir only when empty', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    const b = addAccount(f, 'work');
    writeConv(a.config_dir, 'k1', 'refA');
    const sA = makeSession(f, a.id, 'refA');
    await f.share.adoptIfNeeded(sA);
    const canonical = join(storeRootOf(f), 'k1');

    // A second conversation shares the same store key.
    writeFileSync(join(canonical, 'refB.jsonl'), '{"cwd":"/x"}\n');
    writeFileSync(join(a.config_dir, 'todos', 'refB.json'), '[]');
    const sB = makeSession(f, a.id, 'refB');

    // Archiving A removes only refA's files; the dir + links survive.
    await f.share.removeSessionData(sA);
    expect(existsSync(join(canonical, 'refA.jsonl'))).toBe(false);
    expect(existsSync(join(a.config_dir, 'todos', 'refA.json'))).toBe(false);
    expect(existsSync(join(canonical, 'refB.jsonl'))).toBe(true);
    expect(isSymlink(join(a.config_dir, 'projects', 'k1'))).toBe(true);
    expect(isSymlink(join(b.config_dir, 'projects', 'k1'))).toBe(true);

    // Archiving B empties the dir → dir and every account's link go.
    await f.share.removeSessionData(sB);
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
    await f.share.adoptIfNeeded(sA);
    const canonical = join(storeRootOf(f), 'k1');

    // Account deletion requires archived sessions, then removes its config dir.
    f.stores.sessions.setStatus(sA.id, 'archived');
    const removed = f.stores.removals.deleteAccount(a.id);
    removeDirWithin(f.paths.profilesDir, removed.config_dir);

    // The rm -rf of A's config dir unlinks its symlink but never follows it.
    expect(existsSync(join(canonical, 'refA.jsonl'))).toBe(true);
    expect(f.adapters.get('fake').hasConversation!('refA', b)).toBe(true);
  });

  it('adoptIfNeeded is idempotent — a second call records no new event and keeps the symlink', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    writeConv(a.config_dir, 'k1', 'refA');
    const sA = makeSession(f, a.id, 'refA');
    await f.share.adoptIfNeeded(sA);
    const adoptEvents = () =>
      f.stores.events.list(sA.id).filter((e) => e.type === 'conversation_adopted').length;
    expect(adoptEvents()).toBe(1);

    expect(await f.share.adoptIfNeeded(sA)).toBe(true);
    expect(adoptEvents()).toBe(1);
    expect(isSymlink(join(a.config_dir, 'projects', 'k1'))).toBe(true);
  });
});

/** Write `content` at `<configDir>/projects/<key>/<rel>`, creating parents. */
function writeIn(configDir: string, key: string, rel: string, content: string): void {
  const path = join(configDir, 'projects', key, rel);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
}

describe('ConversationShare memory-safe merge', () => {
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
    await f.share.adoptIfNeeded(makeSession(f, a.id, 'refA'));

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

    await f.share.adoptIfNeeded(makeSession(f, a.id, 'refA'));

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
    await f.share.adoptIfNeeded(makeSession(f, a.id, 'refA'));

    const b = addAccount(f, 'a/b');
    writeIn(b.config_dir, 'k1', 'memory/MEMORY.md', 'three\n');
    await f.share.backfillAccount(b);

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

    await f.share.adoptIfNeeded(makeSession(f, a.id, 'refA'));

    const subagents = join(storeRootOf(f), 'k1', 'refA', 'subagents');
    expect(readdirSync(subagents).sort()).toEqual(['agent-1.jsonl', 'agent-2.jsonl']);
  });

  it('folds a fresh real dir into an existing canonical dir without loss on adoption', async () => {
    const f = fixture({ share: true });
    const a = f.stores.accounts.get(f.ids.account);
    const b = addAccount(f, 'work');
    writeConv(a.config_dir, 'k1', 'refA');
    writeIn(a.config_dir, 'k1', 'memory/a.md', 'A\n');
    await f.share.adoptIfNeeded(makeSession(f, a.id, 'refA'));

    // B's link went missing and the agent wrote a real dir there again.
    rmSync(join(b.config_dir, 'projects', 'k1'), { force: true });
    writeConv(b.config_dir, 'k1', 'refB');
    writeIn(b.config_dir, 'k1', 'memory/b.md', 'B\n');
    await f.share.adoptIfNeeded(makeSession(f, b.id, 'refB'));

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

    await f.share.adoptIfNeeded(makeSession(f, a.id, 'refA'));

    const canonical = join(storeRootOf(f), 'k1');
    expect(readFileSync(join(canonical, 'memory'), 'utf8')).toBe('a file, not a directory\n');
    expect(readFileSync(join(canonical, 'memory.work', 'b.md'), 'utf8')).toBe('B\n');
  });
});
