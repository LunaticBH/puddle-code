import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicPrivateJson } from '@puddle/shared/node';

/**
 * A Windows runtime owner's live ConPTYs, `<runtimeDir>\pty-roots.json`
 * (stage 2 plan, section 1.3). Windows has no hang-up: when an owner dies
 * its pseudoconsoles close with it, and what is attached to them gets
 * CTRL_CLOSE_EVENT. Whoever confirms the owner's death (the supervisor or
 * the daemon) reads this record to end what is still attached to the
 * owner's recorded consoles, and nothing else, and only once the recorded
 * owner, named by its pid and creation time, no longer runs. The daemon's
 * own PTYs are not recorded. Host-local state, never on the wire. This
 * module must not load node-pty: the reap's bundle imports it.
 */

/** The process that wrote the record, as Windows names it. */
export interface PtyRootsOwner {
  pid: number;
  /** Its creation time, Unix ms, as Windows records it (the ConPTY helper's `created`). */
  createdAtMs: number;
}

export interface PtyRootRecord {
  pid: number;
  /** The clock just before `pty.spawn`. */
  startedAtMs: number;
  /** The clock just after `pty.spawn` returned. */
  spawnedAtMs: number;
  /**
   * The root's creation time, as the ConPTY helper held it (conpty-jobs.ts):
   * with it the reap holds the root again, should it outlive its owner.
   */
  createdAtMs?: number;
  /** When the root exited (node-pty's own callback), while its PTY was still being torn down. */
  exitedAtMs?: number;
  /** The PTY's headless console host, as the ConPTY helper told it apart (conpty-jobs.ts). */
  host?: { pid: number; createdAtMs: number };
}

export interface PtyRoots {
  owner: PtyRootsOwner;
  roots: PtyRootRecord[];
}

/** The record's format; a reader refuses any other. */
export const PTY_ROOTS_FORMAT = 1;

export function ptyRootsFile(runtimeDirectory: string): string {
  return join(runtimeDirectory, 'pty-roots.json');
}

/**
 * What the process table may take for this PTY's root while it may still
 * run: node-pty creates the root inside `pty.spawn` (CreateProcessW runs
 * before it returns), so it was created between the clocks around it. The
 * table allows its own clock slack (about 100 ms) on top.
 */
export function conptyRootBounds(root: Pick<PtyRootRecord, 'startedAtMs' | 'spawnedAtMs'>): {
  startedAtMs: number;
  createdBeforeMs: number;
} {
  return { startedAtMs: root.startedAtMs, createdBeforeMs: root.spawnedAtMs };
}

/**
 * Atomically replaces the record (owner-private, flushed before the rename).
 * Best effort: returns false when it could not, since a full disk must not
 * stop a PTY.
 */
export function writePtyRoots(
  file: string,
  owner: PtyRootsOwner,
  roots: readonly PtyRootRecord[],
): boolean {
  try {
    atomicPrivateJson(file, {
      format: PTY_ROOTS_FORMAT,
      owner: { pid: owner.pid, createdAtMs: owner.createdAtMs },
      roots,
    });
    return true;
  } catch {
    return false;
  }
}

const isId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

const isTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/**
 * The record, or null when there is none, it is malformed, of another
 * format, or names no owner. Malformed roots are dropped and malformed
 * optional fields of a root are left out, keeping the root.
 */
export function readPtyRoots(file: string): PtyRoots | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const { format, owner, roots } = parsed as Record<string, unknown>;
  if (format !== PTY_ROOTS_FORMAT || !Array.isArray(roots)) return null;
  const named = owner as { pid?: unknown; createdAtMs?: unknown } | null | undefined;
  if (typeof named !== 'object' || named === null) return null;
  if (!isId(named.pid) || !isId(named.createdAtMs)) return null;
  const records: PtyRootRecord[] = [];
  for (const root of roots as unknown[]) {
    if (typeof root !== 'object' || root === null) continue;
    const { pid, startedAtMs, spawnedAtMs, createdAtMs, exitedAtMs, host } = root as Record<
      string,
      unknown
    >;
    if (!isId(pid) || !isTime(startedAtMs) || !isTime(spawnedAtMs)) continue;
    const record: PtyRootRecord = { pid, startedAtMs, spawnedAtMs };
    if (isId(createdAtMs)) record.createdAtMs = createdAtMs;
    if (isTime(exitedAtMs)) record.exitedAtMs = exitedAtMs;
    const held = host as { pid?: unknown; createdAtMs?: unknown } | null | undefined;
    if (held && isId(held.pid) && isId(held.createdAtMs)) {
      record.host = { pid: held.pid, createdAtMs: held.createdAtMs };
    }
    records.push(record);
  }
  return { owner: { pid: named.pid, createdAtMs: named.createdAtMs }, roots: records };
}
