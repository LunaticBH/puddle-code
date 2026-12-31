import { randomBytes } from 'node:crypto';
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
import { isInsideHostPath, type Account } from '@puddle/shared';
import { sameHostPath } from '../host-path.js';
import { assertNotSymlink, assertPuddleOwnedConfigDir } from '../agents/accounts/owned-dir.js';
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
  /** Selects directory junctions and Windows sharing-violation handling; the host's by default. */
  platform?: NodeJS.Platform;
}

/**
 * Per-profile shared conversation store (Workstream S, SPEC §S). Adopts an
 * agent's per-conversation project dir into a canonical per-(profile, agent)
 * store the first time it appears on disk, then symlinks it back into EVERY
 * account of that profile so the same agent can resume the conversation under
 * a different account without moving files (tier-1 migration groundwork,
 * Task 18). Every filesystem mutation runs under `share:<profile>:<agent>` so
 * concurrent adopt/backfill/reconcile/removal passes never race on the tree.
 *
 * All public methods are idempotent and re-runnable.
 *
 * Windows links with directory junctions, which need no privilege, where a
 * directory symlink needs Developer Mode or elevation (docs/engineering/host/windows-native.md,
 * decision 12). An entry that cannot be linked keeps its own directory and
 * is never shared by copying; a store dir a live agent holds a file open in
 * is left in place and retried on a later pass.
 */
export class ConversationShare {
  constructor(private readonly deps: ConversationShareDeps) {}

  private get platform(): NodeJS.Platform {
    return this.deps.platform ?? process.platform;
  }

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

  /**
   * Runs `fn` under the same lock as adoption, mirroring and reconcile for
   * (profile, agent). A project memory write holds it so an adoption never
   * moves the folder it is renaming into (memory and history M18a). Not
   * reentrant: `fn` must not call another method of this class.
   */
  runUnderStoreLock<T>(profileId: string, agentType: string, fn: () => Promise<T>): Promise<T> {
    return this.deps.mutex.run(`${this.key(agentType)}:${profileId}`, fn);
  }

  /**
   * Where a real dir waits while it is merged into the canonical store, after
   * its account already links to the canonical dir. It sits beside the store
   * root, so key scans never see it, and reconcile finishes anything left there.
   */
  private staging(profileId: string, agentType: string): string {
    const storeRoot = this.deps.paths.profileSessionsDir(profileId, agentType);
    return join(dirname(storeRoot), '.merging', basename(storeRoot));
  }

  private context(account: Account, hooks: ConversationShareHooks): MergeContext {
    return {
      label: account.label,
      hooks,
      staging: this.staging(account.profile_id, account.agent_type),
    };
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
    const outcome = await this.adopt(session, null);
    return outcome !== 'busy' && outcome !== 'absent';
  }

  /**
   * A switch's adoption (SPEC §5): adopts the conversation like `adoptIfNeeded`
   * and links it into `target` even when the source was adopted on an earlier
   * pass. Answers what the target's link came to: `busy` may pass on a retry,
   * `absent` means nothing is on disk, `none` that the agent shares nothing.
   * Nothing is ever copied.
   */
  adoptInto(session: ShareSession, target: Account): Promise<ShareOutcome> {
    return this.adopt(session, target);
  }

  /**
   * Windows, before a switch stops anything: whether the session's account and
   * `target` can each hold a junction to the store, by creating one under a
   * staged name in its store parent (where reconcile removes one a crash
   * leaves) and removing it again. An account whose config dir Puddle did not
   * create, or whose store parent is a link, answers `unlinkable` with nothing
   * written. Off Windows links always work: `linked`.
   */
  async probeLinks(session: ShareSession, target: Account): Promise<ShareOutcome> {
    if (this.platform !== 'win32') return 'linked';
    if (session.agent_type === null || session.account_id === null) return 'none';
    const hooks = this.hooksFor(session.agent_type);
    if (!hooks) return 'none';
    const source = this.deps.accounts.get(session.account_id);
    const agentType = session.agent_type;
    return this.deps.mutex.run(`${this.key(agentType)}:${source.profile_id}`, async () => {
      const storeRoot = this.deps.paths.profileSessionsDir(source.profile_id, agentType);
      mkdirSync(storeRoot, { recursive: true });
      for (const account of [source, target]) {
        const parent = hooks.storeParent(account);
        // Only into a config dir Puddle created, and never through a planted link.
        try {
          assertPuddleOwnedConfigDir(this.deps.paths, account.config_dir);
          assertNotSymlink(parent);
        } catch {
          return 'unlinkable';
        }
        // The store parent, created as an account's first adoption would, so a
        // probe link a crash leaves is one reconcile's staged-link sweep finds.
        mkdirSync(parent, { recursive: true });
        const outcome = probeJunction(parent, storeRoot);
        if (outcome !== 'linked') return outcome;
      }
      return 'linked';
    });
  }

  private async adopt(session: ShareSession, target: Account | null): Promise<ShareOutcome> {
    if (session.agent_type === null || session.account_id === null) return 'none'; // terminal: no conversation
    const hooks = this.hooksFor(session.agent_type);
    if (!hooks) return 'none'; // non-shareable agent: permanent no-op
    const ref = session.agent_session_ref;
    if (!ref) return 'none'; // no ref will ever appear for this row
    const account = this.deps.accounts.get(session.account_id);
    const agentType = session.agent_type;

    return this.deps.mutex.run(`${this.key(agentType)}:${account.profile_id}`, async () => {
      const storeDir = hooks.locateStoreDir(ref, account);
      if (!storeDir) return 'absent'; // agent has not written the conversation yet
      const key = basename(storeDir);
      const canonical = join(
        this.deps.paths.profileSessionsDir(account.profile_id, agentType),
        key,
      );
      if (isSymlink(storeDir)) {
        // Adopted on an earlier pass. A switch still needs the target's link.
        if (!target || target.id === account.id) return 'linked';
        return mirrorLink(
          hooks.storeParent(target),
          key,
          canonical,
          this.context(target, hooks),
          this.platform,
        );
      }

      mkdirSync(dirname(canonical), { recursive: true });
      if (this.platform === 'win32') {
        const outcome = junctionInPlaceOf(storeDir, canonical, this.context(account, hooks));
        // Busy: retry on a later flip. Unlinkable: sharing stays off for it.
        if (outcome !== 'linked') return outcome;
      } else if (existsSync(canonical)) {
        // Another account adopted this key first — fold this dir's files in.
        foldIntoLink(storeDir, canonical, this.context(account, hooks));
      } else {
        renameSync(storeDir, canonical);
        symlinkSync(canonical, storeDir); // absolute target
      }

      // Mirror into every OTHER account of the profile.
      let targetOutcome: ShareOutcome = 'linked';
      for (const sibling of this.siblings(account, agentType)) {
        if (sibling.id === account.id) continue;
        const outcome = mirrorLink(
          hooks.storeParent(sibling),
          key,
          canonical,
          this.context(sibling, hooks),
          this.platform,
        );
        if (sibling.id === target?.id) targetOutcome = outcome;
      }
      this.deps.events.record(session.id, 'conversation_adopted', { key });
      return targetOutcome;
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
        mirrorLink(
          hooks.storeParent(account),
          key,
          canonical,
          this.context(account, hooks),
          this.platform,
        );
      }
    });
  }

  /**
   * Boot pass: for every share-capable account, ensure each canonical key is a
   * correct symlink and drop symlinks whose canonical dir has vanished. A merge
   * that failed earlier is finished first.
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
        finishHeldMerges(storeRoot, hooks, this.staging(profileId, agentType));
        const keys = existsSync(storeRoot)
          ? readdirSync(storeRoot).filter((k) => isDir(join(storeRoot, k)))
          : [];
        for (const account of accounts) {
          const parent = hooks.storeParent(account);
          // Repair or create a link for every live canonical key.
          const ctx = this.context(account, hooks);
          for (const key of keys) {
            mirrorLink(parent, key, join(storeRoot, key), ctx, this.platform);
          }
          // Remove links whose canonical target is gone.
          if (!existsSync(parent)) continue;
          for (const entry of readdirSync(parent)) {
            const link = join(parent, entry);
            const stale = this.platform === 'win32' && STAGED_LINK.test(entry);
            if (isSymlink(link) && (stale || !existsSync(link))) rmSync(link, { force: true });
          }
        }
      });
    }
  }

  /**
   * Deletes this session's own files (its `inStore` JSONL plus each
   * account's `perAccount` ancillary files), and if the canonical store dir
   * is left empty, removes it and every account's symlink to it.
   * Conversations not yet adopted are handled too (files still under the
   * account's own dir). Nothing calls it since archiving became a reversible
   * hide that keeps the conversation (SPEC §4).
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
        const adopted =
          this.platform === 'win32'
            ? isInsideHostPath(realStoreRoot, target) &&
              !sameHostPath(realStoreRoot, target, this.platform)
            : target.startsWith(realStoreRoot + sep);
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

/** What a merge needs besides the two directories. */
interface MergeContext {
  /** Label of the account whose entries are folded in. */
  label: string;
  hooks: ConversationShareHooks;
  /** Private directory where a real dir waits while it is merged. */
  staging: string;
}

/**
 * Replace the real dir `dir` with a link to `canonical`, then fold its entries
 * in. The dir is moved aside into a private staging dir and the link is made
 * at once, so an agent writing by path lands in the canonical dir during the
 * merge instead of in a dir that is being emptied. If the merge fails, the
 * account is already linked and the rest stays in staging, where reconcile
 * finishes it (`finishHeldMerges`).
 */
function foldIntoLink(dir: string, canonical: string, ctx: MergeContext): void {
  const held = join(ctx.staging, `${safeTag(ctx.label)}.${randomBytes(8).toString('hex')}`);
  mkdirSync(held, { recursive: true });
  const moved = join(held, basename(dir));
  renameSync(dir, moved);
  symlinkSync(canonical, dir); // absolute target
  mergeDirInto(moved, canonical, ctx);
  rmdirSync(held);
}

/**
 * Finish merges that failed earlier: every `<tag>.<random>/<key>` left in
 * staging is folded into `<storeRoot>/<key>`. A merge that fails again stays
 * for the next pass.
 */
function finishHeldMerges(storeRoot: string, hooks: ConversationShareHooks, staging: string): void {
  if (!existsSync(staging)) return;
  for (const held of readdirSync(staging)) {
    const heldDir = join(staging, held);
    const dot = held.lastIndexOf('.');
    const ctx = { label: dot > 0 ? held.slice(0, dot) : 'account', hooks, staging };
    try {
      for (const key of readdirSync(heldDir)) {
        mergeDirInto(join(heldDir, key), join(storeRoot, key), ctx);
      }
      rmdirSync(heldDir);
    } catch {
      // Nothing was deleted. The entries stay in staging until a later pass.
    }
  }
}

/**
 * Move every entry of `src` into `dst` without losing anything, then remove
 * the emptied `src`. Directories present on both sides merge recursively, so
 * `memory/` and `<session>/subagents/` written under two accounts keep every
 * file. A byte-identical file (or a symlink with the same target) is the same
 * entry and the incoming copy is dropped. When one regular file is a byte
 * prefix of the other (an append-only file continued on one side), the longer
 * one keeps the name and the prefix is dropped. Any other collision keeps both:
 * the canonical entry stays and the incoming one is renamed with the source
 * account's label (`MEMORY.md` → `MEMORY.<label>.md`, or the adapter's
 * `conflictName`), never over an existing name. Symlinks are compared by
 * target and never followed. `src` is removed with `rmdirSync`, which refuses
 * a non-empty directory, so a failed move surfaces as an error instead of a
 * deletion.
 */
function mergeDirInto(src: string, dst: string, ctx: MergeContext): void {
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
      mergeDirInto(from, to, ctx);
    } else if (sameEntry(from, here, to, there)) {
      rmSync(from, { force: true }); // a file or link, never a directory here
    } else if (isFilePrefix(to, there, from, here)) {
      renameSync(from, to); // the incoming file continues the canonical one
    } else if (isFilePrefix(from, here, to, there)) {
      rmSync(from, { force: true }); // the canonical file already continues it
    } else {
      renameSync(from, freeConflictName(dst, name, ctx, here.isFile()));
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
  return bytesMatch(a, b, aStat.size);
}

/** Two regular files where `short` is a strict byte prefix of `long`. */
function isFilePrefix(short: string, shortStat: Stats, long: string, longStat: Stats): boolean {
  if (!shortStat.isFile() || !longStat.isFile() || shortStat.size >= longStat.size) return false;
  return bytesMatch(short, long, shortStat.size);
}

/**
 * True when the first `length` bytes of both files are equal. Read in fixed
 * chunks, so a large transcript is never loaded whole.
 */
function bytesMatch(a: string, b: string, length: number): boolean {
  const chunk = 64 * 1024;
  const bufA = Buffer.alloc(chunk);
  const bufB = Buffer.alloc(chunk);
  const fdA = openSync(a, 'r');
  try {
    const fdB = openSync(b, 'r');
    try {
      for (let position = 0; position < length;) {
        const want = Math.min(chunk, length - position);
        const readA = readSync(fdA, bufA, 0, want, position);
        const readB = readSync(fdB, bufB, 0, want, position);
        if (readA !== want || readB !== want) return false; // a file shrank
        if (!bufA.subarray(0, want).equals(bufB.subarray(0, want))) return false;
        position += want;
      }
      return true;
    } finally {
      closeSync(fdB);
    }
  } finally {
    closeSync(fdA);
  }
}

/** An account label made safe for a file name. */
function safeTag(label: string): string {
  return label.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^\.+/, '') || 'account';
}

/**
 * A free name in `dir` for an incoming entry that collides with `name`. The
 * adapter's `conflictName` chooses it when it answers. By default the label
 * goes before a file's extension (`MEMORY.work.md`) and after a directory's
 * name (`memory.work`). `-2`, `-3`… are added to the label while taken.
 */
function freeConflictName(dir: string, name: string, ctx: MergeContext, isFile: boolean): string {
  const safe = safeTag(ctx.label);
  const ext = isFile ? extname(name) : '';
  const stem = ext ? name.slice(0, -ext.length) : name;
  for (let n = 1; ; n++) {
    const tag = n === 1 ? safe : `${safe}-${n}`;
    const chosen = ctx.hooks.conflictName?.(name, tag, isFile) ?? `${stem}.${tag}${ext}`;
    const candidate = join(dir, chosen);
    if (!lstatOrNull(candidate)) return candidate;
  }
}

/**
 * Ensure `<parent>/<key>` is an absolute symlink to `canonical`: create it if
 * absent, repoint a wrong symlink, or link a real dir and fold its files into
 * canonical (`foldIntoLink`). Windows makes junctions, and an entry that
 * cannot be linked or is in use keeps its own dir (`junctionInPlaceOf`).
 */
function mirrorLink(
  parent: string,
  key: string,
  canonical: string,
  ctx: MergeContext,
  platform: NodeJS.Platform,
): JunctionOutcome {
  const link = join(parent, key);
  let stat;
  try {
    stat = lstatSync(link);
  } catch {
    stat = null;
  }
  const relink = (): JunctionOutcome => {
    if (platform === 'win32') return createJunction(canonical, link);
    symlinkSync(canonical, link);
    return 'linked';
  };
  if (!stat) {
    mkdirSync(parent, { recursive: true });
    return relink();
  }
  if (stat.isSymbolicLink()) {
    let points: string | null;
    try {
      points = realpathSync(link);
    } catch {
      points = null; // dangling
    }
    const correct =
      points !== null &&
      (platform === 'win32' ? sameHostPath(points, canonical, platform) : points === canonical);
    if (correct) return 'linked';
    rmSync(link, { force: true });
    return relink();
  }
  // A real dir of the same key (e.g. an imported account) — fold it in.
  if (platform === 'win32') return junctionInPlaceOf(link, canonical, ctx);
  foldIntoLink(link, canonical, ctx);
  return 'linked';
}

// --- Windows -----------------------------------------------------------------

/** A junction staged beside its final name; one left behind by a crash is removed at boot. */
const STAGED_LINK = /^\..+\.puddle-link-[0-9a-f]{8}$/;

/**
 * Sharing violations and access refusals that can pass: a file in the tree is
 * open without FILE_SHARE_DELETE, the tree is in use, or an antivirus scanner
 * or indexer briefly holds the parent. Any other failure to create a junction
 * (EINVAL, ENOTSUP, EXDEV, a network volume…) means the volume cannot hold one.
 */
const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** Store dirs already reported busy, so a retry on every status flip logs once. */
const reportedBusy = new Set<string>();

type JunctionOutcome = 'linked' | 'busy' | 'unlinkable';

/**
 * What a switch's adoption or probe came to: a junction outcome, `absent` when
 * the conversation is not on disk, or `none` when the session shares nothing.
 */
export type ShareOutcome = JunctionOutcome | 'absent' | 'none';

/**
 * Whether `dir` can hold a junction to `canonical`: one is created under a
 * staged name and removed again at once. Never touches an existing entry.
 */
function probeJunction(dir: string, canonical: string): JunctionOutcome {
  const staged = join(dir, `.puddle-probe.puddle-link-${randomBytes(4).toString('hex')}`);
  // Busy is logged once per probed dir, so repeated probes add no log lines.
  const outcome = createJunction(canonical, staged, dir);
  if (outcome === 'linked') rmSync(staged, { force: true });
  return outcome;
}

/**
 * A junction at `link` to `canonical`. A busy refusal is retried later and
 * logged once per `dir` (the store dir it is for); any other failure turns
 * sharing off for that entry, with the reason logged.
 */
function createJunction(canonical: string, link: string, dir = link): JunctionOutcome {
  try {
    symlinkSync(canonical, link, 'junction');
    return 'linked';
  } catch (error) {
    const code = errorCode(error);
    if (BUSY.has(code)) {
      if (!reportedBusy.has(dir)) {
        reportedBusy.add(dir);
        console.warn(`cannot create a junction for ${dir} yet (${code}); adoption will retry`);
      }
      return 'busy';
    }
    console.warn(`conversation sharing is off for ${link}: cannot create a junction (${code})`);
    return 'unlinkable';
  }
}

/**
 * Replaces the real store dir `dir` with a junction to `canonical`, moving its
 * entries there. The junction is created first under a staging name, so a
 * volume that cannot hold one leaves `dir` untouched. A file a live agent
 * holds open fails the move: whatever had moved goes back, and the caller
 * retries later. When the way back is refused too, `dir` is linked to the
 * canonical dir directly, or left for a later pass to relink. Nothing is ever
 * copied.
 */
function junctionInPlaceOf(dir: string, canonical: string, ctx: MergeContext): JunctionOutcome {
  const staged = join(
    dirname(dir),
    `.${basename(dir)}.puddle-link-${randomBytes(4).toString('hex')}`,
  );
  const staging = createJunction(canonical, staged, dir);
  if (staging !== 'linked') return staging;
  let undo: () => void;
  try {
    undo = moveStoreDir(dir, canonical, ctx);
  } catch (error) {
    rmSync(staged, { force: true });
    if (!BUSY.has(errorCode(error))) throw error;
    if (!reportedBusy.has(dir)) {
      reportedBusy.add(dir);
      console.warn(
        `conversation store ${dir} is in use (${errorCode(error)}); adoption will retry`,
      );
    }
    return 'busy';
  }
  try {
    renameSync(staged, dir);
  } catch (error) {
    let restored = true;
    try {
      undo();
    } catch {
      restored = false;
    }
    rmSync(staged, { force: true });
    if (!restored && !lstatOrNull(dir)) {
      // Everything is in canonical and `dir` is free: link it in place there.
      // If that is refused too, the account sees the conversation again once
      // a later pass relinks it (a switch's resume or reconcile). Nothing is lost.
      if (createJunction(canonical, dir) !== 'linked') return 'busy';
      reportedBusy.delete(dir);
      return 'linked';
    }
    if (!restored || BUSY.has(errorCode(error))) return 'busy';
    throw error;
  }
  reportedBusy.delete(dir);
  return 'linked';
}

/**
 * Moves `dir` to `canonical` whole, or merges its entries into an existing
 * one, and returns how to put the moved entries back. An entry canonical lacks
 * is moved as it is. The entries both hold are then merged without loss by
 * `mergeDirInto`, which also removes the emptied `dir`. Any failure restores
 * the entries moved whole before rethrowing. Whatever the lossless merge had
 * already folded in stays in canonical, where every account sees it.
 */
function moveStoreDir(dir: string, canonical: string, ctx: MergeContext): () => void {
  if (!existsSync(canonical)) {
    renameSync(dir, canonical);
    return () => renameSync(canonical, dir);
  }
  const moved: string[] = [];
  const undo = () => {
    mkdirSync(dir, { recursive: true });
    for (const name of moved.reverse()) renameSync(join(canonical, name), join(dir, name));
  };
  try {
    for (const name of readdirSync(dir)) {
      if (lstatOrNull(join(canonical, name))) continue; // both hold it: merged below
      renameSync(join(dir, name), join(canonical, name));
      moved.push(name);
    }
    mergeDirInto(dir, canonical, ctx);
  } catch (error) {
    undo();
    throw error;
  }
  return undo;
}

function errorCode(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? String(error);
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
