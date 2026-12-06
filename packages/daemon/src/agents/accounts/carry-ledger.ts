import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readCarrySource } from './carry-files.js';
import { ensureRealDir } from './shared-files.js';

/**
 * The account's record of each carried list as it stood at its last hand-off
 * (SPEC §5, task carry-over). `<config_dir>/puddle-carry/<kind>/<name>.json`
 * holds `{ "version": 1, "files": { "<file>": "<sha256>" } }`: every item file
 * the account held for that list right after a carry, in or out. A later carry
 * into the account can then tell a leftover file nobody changed since (the
 * session deleted it elsewhere) from one that went its own way here.
 *
 * The folder sits beside Claude's own folders and is Puddle's alone. A record
 * that is missing, unreadable or malformed counts as no record, which only
 * ever makes a carry more careful.
 */
export const CARRY_LEDGER_DIR = 'puddle-carry';

/** File name to the sha256 of its bytes. */
export type CarryRecord = ReadonlyMap<string, string>;

const SHA256 = /^[0-9a-f]{64}$/;

export function carryDigest(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

function recordPath(configDir: string, kind: string, name: string): string {
  return join(configDir, CARRY_LEDGER_DIR, kind, `${name}.json`);
}

/** True when every part below `configDir` is a real folder, never a link. */
function realFolders(configDir: string, kind: string): boolean {
  for (const dir of [join(configDir, CARRY_LEDGER_DIR), join(configDir, CARRY_LEDGER_DIR, kind)]) {
    try {
      if (!lstatSync(dir).isDirectory()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** The recorded list, or null when there is no usable record. */
export function readCarryRecord(configDir: string, kind: string, name: string): CarryRecord | null {
  if (!realFolders(configDir, kind)) return null;
  const bytes = readCarrySource(recordPath(configDir, kind, name));
  if (bytes === 'absent' || bytes === 'refused') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.data.toString('utf8'));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const { version, files } = parsed as { version?: unknown; files?: unknown };
  if (version !== 1 || typeof files !== 'object' || files === null || Array.isArray(files))
    return null;
  const record = new Map<string, string>();
  for (const [file, digest] of Object.entries(files)) {
    if (typeof digest !== 'string' || !SHA256.test(digest)) return null;
    record.set(file, digest);
  }
  return record;
}

/**
 * Replaces the record, or removes it when `record` is null, and returns the
 * undo that puts back what was there before. Folders are created only as real
 * folders, and the undo removes them again when it leaves them empty.
 */
export function writeCarryRecord(
  configDir: string,
  kind: string,
  name: string,
  record: CarryRecord | null,
): () => void {
  const path = recordPath(configDir, kind, name);
  const before = realFolders(configDir, kind) ? readCarrySource(path) : 'absent';
  if (before === 'refused') throw new Error('carry record is not a regular file');
  const previous = before === 'absent' ? null : before.data;
  if (record === null) {
    if (previous !== null) unlinkSync(path);
  } else {
    const files = Object.fromEntries([...record].sort(([a], [b]) => (a < b ? -1 : 1)));
    put(configDir, kind, path, Buffer.from(`${JSON.stringify({ version: 1, files })}\n`));
  }
  return () => {
    if (previous !== null) {
      put(configDir, kind, path, previous);
      return;
    }
    try {
      unlinkSync(path);
    } catch {
      /* Never written, or already gone. */
    }
    for (const dir of [
      join(configDir, CARRY_LEDGER_DIR, kind),
      join(configDir, CARRY_LEDGER_DIR),
    ]) {
      try {
        rmdirSync(dir);
      } catch {
        /* Holds other records. */
      }
    }
  };
}

function put(configDir: string, kind: string, path: string, data: Buffer): void {
  ensureRealDir(join(configDir, CARRY_LEDGER_DIR));
  ensureRealDir(join(configDir, CARRY_LEDGER_DIR, kind));
  const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(temporary, data, { flag: 'wx', mode: 0o600 });
  try {
    renameSync(temporary, path);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      /* Already gone. */
    }
    throw error;
  }
}
