import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  type Stats,
} from 'node:fs';
import { basename, dirname, extname, join, sep } from 'node:path';
import type { Account } from '@puddle/shared';
import type { AdapterRegistry } from '../agents/registry.js';
import type { ConversationShareHooks } from '../agents/adapter.js';
import type { AccountStore } from '../db/stores/accounts.js';
import type { EventStore } from '../db/stores/events.js';
import type { KeyedMutex } from '../git/mutex.js';
import type { PuddlePaths } from '../paths.js';

/** The subset of a session row the share manager needs. */
export interface ShareSession {
  id: string;
  /** Null for terminal sessions, which have no conversation to share. */
  agent_type: string | null;
  /** Null for terminal sessions, which have no account. */
  account_id: number | null;
  agent_session_ref: string | null;
}

export interface ConversationShareDeps {
  accounts: AccountStore;
  adapters: AdapterRegistry;
  paths: PuddlePaths;
  mutex: KeyedMutex;
  events: EventStore;
}

/**
 * Per-profile shared conversation store (Workstream S, SPEC §S). Adopts an
 * agent's per-conversation project dir into a canonical per-(profile, agent)
 * store the first time it appears on disk, then symlinks it back into EVERY
 * account of that profile so the same agent can resume the conversation under
 * a different account without moving files (tier-1 migration groundwork,
 * Task 18). Every filesystem mutation runs under `share:<profile>:<agent>` so
 * concurrent adopt/backfill/reconcile/archive passes never race on the tree.
 *
 * All public methods are idempotent and re-runnable.
 */
export class ConversationShare {
  constructor(private readonly deps: ConversationShareDeps) {}

  private hooksFor(agentType: string): ConversationShareHooks | null {
    let adapter;
    try {
      adapter = this.deps.adapters.get(agentType);
    } catch {
      return null; // unknown agent type — nothing to share
    }
    return adapter.conversationShare ?? null;
  }

  private key(agentType: string): string {
    return `share:${agentType}`;
  }

  /** Accounts of the same (profile, agent) as `account`, that account first. */
  private siblings(account: Account, agentType: string): Account[] {
    return this.deps.accounts.list(account.profile_id).filter((a) => a.agent_type === agentType);
  }

  /**
   * Adopt-after-first-write pass. Returns true once the conversation is adopted
   * (a symlink is in place) OR the agent is non-shareable — i.e. there is no
   * point retrying; false when nothing is on disk yet (retry on a later flip).
   */
  async adoptIfNeeded(session: ShareSession): Promise<boolean> {
    if (session.agent_type === null || session.account_id === null) return true; // terminal: no conversation
    const hooks = this.hooksFor(session.agent_type);
    if (!hooks) return true; // non-shareable agent: permanent no-op
    const ref = session.agent_session_ref;
    if (!ref) return true; // no ref will ever appear for this row
    const account = this.deps.accounts.get(session.account_id);
    const agentType = session.agent_type;

    return this.deps.mutex.run(`${this.key(agentType)}:${account.profile_id}`, async () => {
      const storeDir = hooks.locateStoreDir(ref, account);
      if (!storeDir) return false; // agent has not written the conversation yet
      if (isSymlink(storeDir)) return true; // adopted on an earlier pass

      const key = basename(storeDir);
      const canonical = join(
        this.deps.paths.profileSessionsDir(account.profile_id, agentType),
        key,
      );
      mkdirSync(dirname(canonical), { recursive: true });
      if (existsSync(canonical)) {
        // Another account adopted this key first — fold this dir's files in.
        mergeDirInto(storeDir, canonical, account.label);
      } else {
        renameSync(storeDir, canonical);
      }
      symlinkSync(canonical, storeDir); // absolute target

      // Mirror into every OTHER account of the profile.
      for (const sibling of this.siblings(account, agentType)) {
        if (sibling.id === account.id) continue;
        mirrorLink(hooks.storeParent(sibling), key, canonical, sibling.label);
      }
      this.deps.events.record(session.id, 'conversation_adopted', { key });
      return true;
    });
  }

  /**
   * Link every existing canonical store key of the account's (profile, agent)
   * into the new account. Called after the config dir is prepared/imported; an
   * imported dir that already holds a real dir of the same key is merged in.
   */
  async backfillAccount(account: Account): Promise<void> {
    const hooks = this.hooksFor(account.agent_type);
    if (!hooks) return;
    const agentType = account.agent_type;
    await this.deps.mutex.run(`${this.key(agentType)}:${account.profile_id}`, async () => {
      const storeRoot = this.deps.paths.profileSessionsDir(account.profile_id, agentType);
      if (!existsSync(storeRoot)) return;
      for (const key of readdirSync(storeRoot)) {
        const canonical = join(storeRoot, key);
        if (!isDir(canonical)) continue;
        mirrorLink(hooks.storeParent(account), key, canonical, account.label);
      }
    });
  }

  /**
   * Boot pass: for every share-capable account, ensure each canonical key is a
   * correct symlink and drop symlinks whose canonical dir has vanished.
   */
  async reconcile(): Promise<void> {
    // Group accounts by (profile, agent) so each group is one mutex section.
    const groups = new Map<string, { profileId: string; agentType: string; accounts: Account[] }>();
    for (const account of this.deps.accounts.list()) {
      if (!this.hooksFor(account.agent_type)) continue;
      const gk = `${account.profile_id}\0${account.agent_type}`;
      let group = groups.get(gk);
      if (!group) {
        group = { profileId: account.profile_id, agentType: account.agent_type, accounts: [] };
        groups.set(gk, group);
      }
      group.accounts.push(account);
    }
    for (const { profileId, agentType, accounts } of groups.values()) {
      const hooks = this.hooksFor(agentType)!;
      await this.deps.mutex.run(`${this.key(agentType)}:${profileId}`, async () => {
        const storeRoot = this.deps.paths.profileSessionsDir(profileId, agentType);
        const keys = existsSync(storeRoot)
          ? readdirSync(storeRoot).filter((k) => isDir(join(storeRoot, k)))
          : [];
        for (const account of accounts) {
          const parent = hooks.storeParent(account);
          // Repair or create a link for every live canonical key.
          for (const key of keys) mirrorLink(parent, key, join(storeRoot, key), account.label);
          // Remove links whose canonical target is gone.
          if (!existsSync(parent)) continue;
          for (const entry of readdirSync(parent)) {
            const link = join(parent, entry);
            if (isSymlink(link) && !existsSync(link)) rmSync(link, { force: true });
          }
        }
      });
    }
  }

  /**
   * Archive-time cleanup: delete this session's own files (its `inStore` JSONL
   * plus each account's `perAccount` ancillary files), and if the canonical
   * store dir is left empty, remove it and every account's symlink to it.
   * Conversations not yet adopted are handled too (files still under the
   * account's own dir).
   */
  async removeSessionData(session: ShareSession): Promise<void> {
    if (session.agent_type === null || session.account_id === null) return; // terminal: no conversation
    const hooks = this.hooksFor(session.agent_type);
    if (!hooks) return;
    const ref = session.agent_session_ref;
    if (!ref) return;
    const account = this.deps.accounts.get(session.account_id);
    const agentType = session.agent_type;
    await this.deps.mutex.run(`${this.key(agentType)}:${account.profile_id}`, async () => {
      const siblings = this.siblings(account, agentType);
      // Resolve the real store dir holding this ref: the account's link (which
      // realpath resolves to the canonical dir), else a scan of the canonical
      // root (covers a repaired-away link), else nothing.
      const located = hooks.locateStoreDir(ref, account);
      const storeRoot = this.deps.paths.profileSessionsDir(account.profile_id, agentType);
      const target = located
        ? realpathSync(located)
        : scanStoreRoot(hooks, ref, account, storeRoot);
      if (!target) return;

      // Delete the shared JSONL once, and each account's ancillary files.
      for (const path of hooks.sessionFiles(ref, target, account).inStore) {
        rmSync(path, { force: true });
      }
      for (const sibling of siblings) {
        for (const path of hooks.sessionFiles(ref, target, sibling).perAccount) {
          rmSync(path, { force: true });
        }
      }

      // If the store dir is now empty, drop it and any symlinks pointing at it.
      if (isDir(target) && readdirSync(target).length === 0) {
        // `target` is realpath'd (e.g. /private/var on macOS), so compare
        // against the realpath'd store root before removing the mirror links.
        const realStoreRoot = existsSync(storeRoot) ? realpathSync(storeRoot) : storeRoot;
        const adopted = target.startsWith(realStoreRoot + sep);
        rmSync(target, { recursive: true, force: true });
        if (adopted) {
          const key = basename(target);
          for (const sibling of siblings) {
            const link = join(hooks.storeParent(sibling), key);
            if (isSymlink(link)) rmSync(link, { force: true });
          }
        }
      }
    });
  }
}

/** True if `path` is a symlink (not the thing it points at). */
function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** True if `path` is a real directory (following symlinks). */
function isDir(path: string): boolean {
  try {
    return existsSync(path) && lstatSync(realpathSync(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Move every entry of `src` into `dst` without losing anything, then remove
 * the emptied `src`. Directories present on both sides merge recursively, so
 * `memory/` and `<session>/subagents/` written under two accounts keep every
 * file. A byte-identical file (or a symlink with the same target) is the same
 * entry and the incoming copy is dropped. Any other collision keeps both: the
 * canonical entry stays and the incoming one is renamed with the source
 * account's label (`MEMORY.md` → `MEMORY.<label>.md`), never over an existing
 * name. `src` is removed with `rmdirSync`, which refuses a non-empty directory,
 * so a failed move surfaces as an error instead of a deletion.
 */
function mergeDirInto(src: string, dst: string, label: string): void {
  mkdirSync(dst, { recursive: true });
  for (const name of readdirSync(src)) {
    const from = join(src, name);
    const to = join(dst, name);
    const there = lstatOrNull(to);
    if (!there) {
      renameSync(from, to);
      continue;
    }
    const here = lstatSync(from);
    if (here.isDirectory() && there.isDirectory()) {
      mergeDirInto(from, to, label);
    } else if (sameEntry(from, here, to, there)) {
      rmSync(from, { force: true }); // a file or link, never a directory here
    } else {
      renameSync(from, freeConflictName(dst, name, label, here.isFile()));
    }
  }
  rmdirSync(src);
}

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

/** Two non-directory entries that hold the same thing. */
function sameEntry(a: string, aStat: Stats, b: string, bStat: Stats): boolean {
  if (aStat.isSymbolicLink() && bStat.isSymbolicLink()) return readlinkSync(a) === readlinkSync(b);
  if (!aStat.isFile() || !bStat.isFile() || aStat.size !== bStat.size) return false;
  return sameFileBytes(a, b);
}

/** Compare two files of equal size in fixed chunks, so a large transcript is never loaded whole. */
function sameFileBytes(a: string, b: string): boolean {
  const chunk = 64 * 1024;
  const bufA = Buffer.alloc(chunk);
  const bufB = Buffer.alloc(chunk);
  const fdA = openSync(a, 'r');
  try {
    const fdB = openSync(b, 'r');
    try {
      for (;;) {
        const readA = readSync(fdA, bufA, 0, chunk, null);
        const readB = readSync(fdB, bufB, 0, chunk, null);
        if (readA !== readB) return false;
        if (readA === 0) return true;
        if (!bufA.subarray(0, readA).equals(bufB.subarray(0, readB))) return false;
      }
    } finally {
      closeSync(fdB);
    }
  } finally {
    closeSync(fdA);
  }
}

/**
 * A free name in `dir` for an incoming entry that collides with `name`: the
 * label goes before a file's extension (`MEMORY.work.md`) and after a
 * directory's name (`memory.work`), with `-2`, `-3`… added while taken.
 */
function freeConflictName(dir: string, name: string, label: string, isFile: boolean): string {
  const safe = label.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^\.+/, '') || 'account';
  const ext = isFile ? extname(name) : '';
  const stem = ext ? name.slice(0, -ext.length) : name;
  for (let n = 1; ; n++) {
    const candidate = join(dir, `${stem}.${safe}${n === 1 ? '' : `-${n}`}${ext}`);
    if (!lstatOrNull(candidate)) return candidate;
  }
}

/**
 * Ensure `<parent>/<key>` is an absolute symlink to `canonical`: create it if
 * absent, repoint a wrong symlink, or merge a real dir's files into canonical
 * and replace it with the link.
 */
function mirrorLink(parent: string, key: string, canonical: string, label: string): void {
  const link = join(parent, key);
  let stat;
  try {
    stat = lstatSync(link);
  } catch {
    stat = null;
  }
  if (!stat) {
    mkdirSync(parent, { recursive: true });
    symlinkSync(canonical, link);
    return;
  }
  if (stat.isSymbolicLink()) {
    let points: string | null;
    try {
      points = realpathSync(link);
    } catch {
      points = null; // dangling
    }
    if (points !== canonical) {
      rmSync(link, { force: true });
      symlinkSync(canonical, link);
    }
    return;
  }
  // A real dir of the same key (e.g. an imported account) — fold it in.
  mergeDirInto(link, canonical, label);
  symlinkSync(canonical, link);
}

/** Find the canonical store dir under `storeRoot` that holds `ref`, or null. */
function scanStoreRoot(
  hooks: ConversationShareHooks,
  ref: string,
  account: Account,
  storeRoot: string,
): string | null {
  if (!existsSync(storeRoot)) return null;
  for (const key of readdirSync(storeRoot)) {
    const dir = join(storeRoot, key);
    if (!isDir(dir)) continue;
    if (hooks.sessionFiles(ref, dir, account).inStore.some((p) => existsSync(p))) return dir;
  }
  return null;
}
