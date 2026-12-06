import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { SharedConfigCategory, SharedConfigItem, SharedItemExpectation } from '../adapter.js';
import { JsonFileError, readJsonFile, updateJsonFile, type JsonObject } from './json-file.js';
import { ForeignPathError, assertNotSymlink } from './owned-dir.js';
import { LEDGER_FILE, SharedItemRefusal } from './shared-files.js';

/**
 * A shared overlay merged into one JSON object file of each account by
 * top-level key (SPEC §5, "Shared profile config"), for example Claude's
 * `settings.json`. The adapter names the files, the keys Puddle keeps for
 * itself and the value rules it knows. This module owns the merge, the ledger
 * and the refusals.
 */
export interface KeyOverlay {
  category: SharedConfigCategory;
  /** The field of the account's ledger that records this overlay's keys. */
  ledgerField: string;
  /** The overlay in the shared folder. Absent means no keys. */
  source: string;
  /** The account's file the keys are merged into. */
  target: string;
  /**
   * The field of the overlay's object that holds its keys, when they are not
   * at the top level (for example `mcpServers`). An absent field means no keys.
   */
  sourceField?: string;
  /**
   * The field of the account's object that holds the keys, when they are not
   * at the top level. Every other field of that file is passed through as it
   * is. An absent field is created on the first write.
   */
  targetField?: string;
  /**
   * Lists the account's keys that neither the overlay nor the ledger names as
   * `extra`, so the owner can share one. Off for top-level settings, where it
   * would list every key of every account.
   */
  listExtra?: boolean;
  /**
   * The account's file is never created. When it is absent, at the read the
   * write itself makes, keys are reported as a compare would and nothing is
   * written, so a file removed meanwhile does not come back with only the
   * overlay's keys.
   */
  requireTarget?: boolean;
  /**
   * An account's file larger than this many bytes is one conflict item and is
   * never read, so an agent's ever-growing file cannot block the daemon.
   */
  maxTargetBytes?: number;
  /** Keys the overlay may not carry, each with the reason given in a refusal. */
  reserved: Readonly<Record<string, string>>;
  /**
   * Why the agent would refuse `value` for `key`, null when it accepts it, or
   * undefined when no rule is known (the value passes through unvalidated).
   */
  problem(key: string, value: unknown): string | null | undefined;
}

/**
 * The shared folder holds an overlay Puddle refuses: not a JSON object, a
 * reserved key, or a value that breaks a known rule. The message names the
 * item and the reason only, never a value or file content.
 */
export class SharedConfigInvalid extends Error {
  constructor(
    readonly item: string,
    readonly why: string,
  ) {
    super(`${item}: ${why}`);
    this.name = 'SharedConfigInvalid';
  }
}

/**
 * Errors reading or replacing the account's file (a directory, no permission,
 * a symlink loop) that make it one conflict item rather than failing the
 * account, so the other categories' report survives.
 */
const UNREADABLE_TARGET = new Set(['EISDIR', 'EACCES', 'EPERM', 'ELOOP']);

/** Larger overlays are not shared config. They are a conflict and never read whole. */
const MAX_OVERLAY_BYTES = 1024 * 1024;

type Overlay =
  | { kind: 'keys'; keys: Map<string, unknown> }
  /** A symlink, directory, oversized or unreadable overlay: never followed or read. */
  | { kind: 'other' }
  | { kind: 'invalid'; error: SharedConfigInvalid };

/**
 * Throws `SharedConfigInvalid` when the overlay would be refused, so a route
 * can answer before anything is written. A missing overlay is accepted. A
 * symlinked or unreadable one is refused as well.
 */
export function checkKeyOverlay(overlay: KeyOverlay): void {
  const read = readOverlay(overlay);
  if (read.kind === 'invalid') throw read.error;
  if (read.kind === 'other') {
    throw new SharedConfigInvalid(basename(overlay.source), 'not a regular file Puddle will read');
  }
}

/**
 * Throws `JsonFileError('corrupt')` when the account's ledger field for this
 * overlay is malformed. An agent's sync calls it before writing any category,
 * so a corrupt ledger aborts the account without writing (SPEC §5).
 */
export function checkKeyLedger(configDir: string, overlay: KeyOverlay): void {
  readRecorded(configDir, overlay.ledgerField);
}

/** The digest of the value Puddle last settled for a key and whether Puddle wrote it. */
interface Settled {
  sha256: string;
  written: boolean;
}

/**
 * One recorded key. `prior` is present while a write is unfinished: Puddle
 * records the value it is about to write before it changes the account's
 * file, with the entry that write replaces (null when there was none). The
 * next pass settles it by the account's value (`settle`), so a write whose
 * final ledger update failed is still known as Puddle's, and one that never
 * landed keeps the entry it would have replaced.
 */
interface Recorded extends Settled {
  prior?: Settled | null;
}

/**
 * The entry a key's rule works from. An unfinished write landed when the
 * account holds its value, and otherwise never happened.
 */
function settle(
  entry: Recorded | undefined,
  current: JsonObject,
  key: string,
): Settled | undefined {
  if (entry === undefined) return undefined;
  if (entry.prior === undefined) return { sha256: entry.sha256, written: entry.written };
  const account = Object.hasOwn(current, key) ? digestOf(current[key]) : null;
  if (account === entry.sha256) return { sha256: entry.sha256, written: true };
  return entry.prior ?? undefined;
}

/** The account's `targetField` holds something other than an object: one conflict item. */
class TargetNotObject extends Error {
  constructor() {
    super('target field is not a JSON object');
  }
}

/** Carries a failed intent write out of the account file's update, so it is not a conflict. */
class IntentNotRecorded extends Error {
  constructor(readonly reason: unknown) {
    super('ledger intent not recorded');
  }
}

/**
 * Merges the overlay's keys into the account's file when `write` is true, or
 * only compares when it is false, under the ledger rule:
 *
 * - The account has no value, or still holds the value the ledger recorded:
 *   write the overlay's value.
 * - The account value equals the overlay's: record it, not as written.
 * - The account value differs from both: a local change, left alone.
 * - The overlay no longer has the key: a value Puddle wrote that still
 *   matches the ledger is removed. Any other value stays and is reported as
 *   extra. A key gone from both sides has its ledger entry dropped.
 *
 * Values are compared as JSON with object keys sorted, so the agent rewriting
 * the file with another key order or spacing is not a local change. Keys the
 * account has that neither the overlay nor the ledger names are not listed.
 *
 * An overlay Puddle refuses, or one that is a symlink, writes nothing and is
 * one conflict item (the offending key, or the overlay's file name). A corrupt,
 * oversized (`maxTargetBytes`), symlinked or unreadable account file is one
 * conflict item named after it and is left as it is. A corrupt ledger throws
 * before anything is written.
 *
 * Each value Puddle writes is recorded in the ledger as an unfinished write
 * before the account's file changes, so a failed ledger update afterwards is
 * only logged: the next pass settles the entry (`Recorded.prior`).
 */
export function syncKeyOverlay(
  configDir: string,
  overlay: KeyOverlay,
  write: boolean,
): SharedConfigItem[] {
  const read = readOverlay(overlay);
  if (read.kind === 'invalid') return [conflict(overlay, read.error.item)];
  if (read.kind === 'other') return [conflict(overlay, basename(overlay.source))];
  const recorded = readRecorded(configDir, overlay.ledgerField);
  const shared = new Map([...read.keys].map(([key, value]) => [key, digestOf(value)]));
  const named = [...new Set([...shared.keys(), ...recorded.keys()])];
  // Nothing to merge: the account's file is not read, so a corrupt one is
  // reported only once the overlay names a key.
  if (named.length === 0 && !overlay.listExtra) return [];
  let items: SharedConfigItem[] = [];
  let updates = new Map<string, Recorded | null>();
  /** Whether the last merge asked for a write. Null until a merge ran. */
  let wanted = null as boolean | null;
  const merge = (current: JsonObject, writing: boolean): JsonObject | undefined => {
    // Reruns from scratch when another writer changed the file meanwhile.
    items = [];
    updates = new Map();
    wanted = false;
    const intents = new Map<string, Recorded>();
    let dirty = false;
    const field = overlay.targetField;
    const held = field === undefined ? current : current[field];
    if (held !== undefined && !isObject(held)) throw new TargetNotObject();
    const entries: JsonObject = held ?? {};
    const names = overlay.listExtra
      ? [...new Set([...named, ...Object.keys(entries).filter((k) => k !== '__proto__')])]
      : named;
    names.sort();
    for (const key of names) {
      const entry = recorded.get(key);
      const settled = settle(entry, entries, key);
      const result = syncKey(key, entries, read.keys, shared.get(key), settled, writing);
      if (result.item) items.push({ category: overlay.category, name: key, ...result.item });
      let update = result.update;
      // An unfinished write is settled now: its entry loses the marker.
      if (update === undefined && entry?.prior !== undefined) update = settled ?? null;
      if (update !== undefined) updates.set(key, update);
      if (result.apply) {
        result.apply(entries);
        dirty = true;
        if (update?.written) intents.set(key, { ...update, prior: settled ?? null });
      }
    }
    if (!writing || !dirty) return undefined;
    if (field !== undefined && held === undefined) defineData(current, field, entries);
    // Intent first: once the account's file holds a value Puddle wrote,
    // the ledger already says so, even when the update below fails.
    if (intents.size > 0) {
      try {
        writeRecorded(configDir, overlay.ledgerField, intents);
      } catch (error) {
        throw new IntentNotRecorded(error);
      }
    }
    wanted = true;
    return current;
  };
  try {
    const written = updateJsonFile(overlay.target, (current) => merge(current, write), {
      onCorrupt: 'abort',
      onAbsent: overlay.requireTarget ? 'skip' : 'empty',
      maxBytes: overlay.maxTargetBytes,
    });
    // The account has no file at the write's own read: nothing was written, so
    // report what a compare would and record nothing. An intent an earlier
    // attempt recorded settles on the next pass.
    if (overlay.requireTarget && !written && wanted !== false) {
      merge({}, false);
      return items;
    }
  } catch (error) {
    if (error instanceof IntentNotRecorded) throw error.reason;
    if (error instanceof TargetNotObject || unreadable(error)) {
      return [conflict(overlay, basename(overlay.target))];
    }
    throw error;
  }
  if (write && updates.size > 0) {
    try {
      writeRecorded(configDir, overlay.ledgerField, updates);
    } catch (error) {
      // Logged, not thrown: the file may already be written, and every key
      // written carries its intent, so the next pass settles it.
      const why = error instanceof Error ? error.message : String(error);
      console.warn(
        `${basename(overlay.target)}: merged, but not yet recorded in ${LEDGER_FILE}: ${why}`,
      );
    }
  }
  return items;
}

/**
 * "Make this the shared version" for one key: copies the account's value of
 * `name` into the overlay's file, keeping every other key and field there,
 * and records it in that account's ledger. The value was the account's own,
 * so it is recorded as found, not written, and Puddle never removes it from
 * that account later, unless Puddle had written those exact bytes before. The
 * account's file is only read.
 *
 * Refuses with `SharedItemRefusal`, writing nothing: `absent` when the account
 * has no such key, `conflict` when either file is corrupt, a symlink or
 * unreadable, or the value breaks a rule, and `changed` when a side no longer
 * holds the digest in `expected` or the overlay changed while it was being
 * replaced. A refusal names the key only, never a value.
 */
export function adoptKeyEntry(
  configDir: string,
  overlay: KeyOverlay,
  name: string,
  expected: SharedItemExpectation = {},
): SharedConfigItem {
  let account: JsonObject;
  try {
    account = readJsonFile(overlay.target, { maxBytes: overlay.maxTargetBytes });
  } catch (error) {
    if (unreadable(error)) throw new SharedItemRefusal('conflict', name);
    throw error;
  }
  const field = overlay.targetField;
  const held = field === undefined ? account : account[field];
  if (held !== undefined && !isObject(held)) throw new SharedItemRefusal('conflict', name);
  if (held === undefined || name === '__proto__' || !Object.hasOwn(held, name)) {
    throw new SharedItemRefusal('absent', name);
  }
  const value = held[name];
  const accountSha = digestOf(value);
  if (expected.account !== undefined && expected.account !== accountSha) {
    throw new SharedItemRefusal('changed', name);
  }
  if (refuse(overlay, name, value) !== null) throw new SharedItemRefusal('conflict', name);
  const read = readOverlay(overlay);
  if (read.kind !== 'keys') throw new SharedItemRefusal('conflict', name);
  const sharedSha = read.keys.has(name) ? digestOf(read.keys.get(name)) : null;
  if (expected.shared !== undefined && expected.shared !== sharedSha) {
    throw new SharedItemRefusal('changed', name);
  }
  const recorded = readRecorded(configDir, overlay.ledgerField);
  try {
    updateJsonFile(
      overlay.source,
      (current) => {
        let inner = current;
        const sourceField = overlay.sourceField;
        if (sourceField !== undefined) {
          const existing = Object.hasOwn(current, sourceField) ? current[sourceField] : undefined;
          if (existing !== undefined && !isObject(existing)) {
            throw new SharedItemRefusal('changed', name);
          }
          inner = existing ?? {};
          if (existing === undefined) defineData(current, sourceField, inner);
        }
        const now = Object.hasOwn(inner, name) ? digestOf(inner[name]) : null;
        if (now !== sharedSha) throw new SharedItemRefusal('changed', name);
        defineData(inner, name, value);
        return current;
      },
      { onCorrupt: 'abort' },
    );
  } catch (error) {
    if (error instanceof SharedItemRefusal) throw error;
    if (error instanceof JsonFileError) throw new SharedItemRefusal('changed', name);
    if (unreadable(error)) throw new SharedItemRefusal('conflict', name);
    throw error;
  }
  const before = settle(recorded.get(name), held, name);
  const written = before?.written === true && before.sha256 === accountSha;
  try {
    writeRecorded(
      configDir,
      overlay.ledgerField,
      new Map([[name, { sha256: accountSha, written }]]),
    );
  } catch (error) {
    // Both sides already hold the same value, so the next apply records it.
    const why = error instanceof Error ? error.message : String(error);
    console.warn(
      `${name}: made the shared version, but not yet recorded in ${LEDGER_FILE}: ${why}`,
    );
  }
  return {
    category: overlay.category,
    name,
    state: 'in_sync',
    changed: true,
    account_sha256: accountSha,
    shared_sha256: accountSha,
  };
}

/** A file Puddle will not read or replace: corrupt, too large, a symlink, a folder, forbidden. */
function unreadable(error: unknown): boolean {
  return (
    error instanceof ForeignPathError ||
    (error instanceof JsonFileError && (error.code === 'corrupt' || error.code === 'too_large')) ||
    UNREADABLE_TARGET.has((error as NodeJS.ErrnoException).code ?? '')
  );
}

interface KeyResult {
  item: Omit<SharedConfigItem, 'category' | 'name'> | null;
  /** The ledger change this key needs once the file is written. */
  update?: Settled | null;
  /** The change to the account's object, made only when writing. */
  apply?: (settings: JsonObject) => void;
}

function syncKey(
  key: string,
  current: JsonObject,
  overlay: Map<string, unknown>,
  shared: string | undefined,
  recorded: Settled | undefined,
  write: boolean,
): KeyResult {
  const account = Object.hasOwn(current, key) ? digestOf(current[key]) : null;
  const state = (s: SharedConfigItem['state'], changed: boolean, a = account) => ({
    state: s,
    changed,
    account_sha256: a,
    shared_sha256: shared ?? null,
  });
  if (shared === undefined) {
    if (account === null) return { item: null, update: null };
    if (!write || !recorded?.written || account !== recorded.sha256) {
      return { item: state('extra', false) };
    }
    return {
      item: state('in_sync', true, null),
      update: null,
      apply: (settings) => {
        delete settings[key];
      },
    };
  }
  if (account === shared) {
    // Found equal, not written: Puddle never removes this value.
    const update = recorded?.sha256 === shared ? undefined : { sha256: shared, written: false };
    return { item: state('in_sync', false), update };
  }
  if (account !== null && account !== recorded?.sha256) {
    return { item: state('local_change', false) };
  }
  if (!write) return { item: state('missing', false) };
  return {
    item: state('in_sync', true, shared),
    update: { sha256: shared, written: true },
    apply: (settings) => {
      // `__proto__` never reaches here (readOverlay refuses it), and a data
      // property is defined rather than assigned all the same.
      defineData(settings, key, overlay.get(key));
    },
  };
}

/** Sets a key as a data property, so no key can ever change an object's prototype. */
function defineData(target: JsonObject, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function conflict(overlay: KeyOverlay, name: string): SharedConfigItem {
  return { category: overlay.category, name, state: 'conflict', changed: false };
}

/** Reads and checks the overlay without following a symlink at its path. */
function readOverlay(overlay: KeyOverlay): Overlay {
  const file = overlay.source;
  const name = basename(file);
  let stat;
  try {
    stat = lstatSync(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'keys', keys: new Map() };
    return { kind: 'other' };
  }
  if (!stat.isFile() || stat.size > MAX_OVERLAY_BYTES) return { kind: 'other' };
  let raw: Buffer;
  try {
    // O_NOFOLLOW is POSIX only. On win32 the lstat above is the check.
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile() || opened.size > MAX_OVERLAY_BYTES) return { kind: 'other' };
      raw = readFileSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    return { kind: 'other' };
  }
  let value: unknown;
  try {
    value = JSON.parse(raw.toString('utf8'));
  } catch {
    // Node's parse errors quote the input, so only a fixed reason is kept.
    value = undefined;
  }
  if (!isObject(value)) {
    return { kind: 'invalid', error: new SharedConfigInvalid(name, 'not a valid JSON object') };
  }
  let source = value;
  const field = overlay.sourceField;
  if (field !== undefined) {
    if (!Object.hasOwn(value, field)) return { kind: 'keys', keys: new Map() };
    const inner = value[field];
    if (!isObject(inner)) {
      return { kind: 'invalid', error: new SharedConfigInvalid(field, 'not a JSON object') };
    }
    source = inner;
  }
  const keys = new Map<string, unknown>();
  for (const key of Object.keys(source)) {
    const refusal = refuse(overlay, key, source[key]);
    if (refusal) return { kind: 'invalid', error: new SharedConfigInvalid(key, refusal) };
    keys.set(key, source[key]);
  }
  return { kind: 'keys', keys };
}

function refuse(overlay: KeyOverlay, key: string, value: unknown): string | null {
  if (key === '__proto__') return 'not a key Puddle will write';
  if (Object.hasOwn(overlay.reserved, key)) return overlay.reserved[key] ?? 'reserved';
  return overlay.problem(key, value) ?? null;
}

/** The overlay keys this account's ledger records. A missing ledger is empty. */
function readRecorded(configDir: string, field: string): Map<string, Recorded> {
  const file = join(configDir, LEDGER_FILE);
  assertNotSymlink(file);
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    value = undefined;
  }
  const entries = isObject(value) ? (value[field] ?? {}) : undefined;
  if (!isObject(entries)) throw new JsonFileError('corrupt', file);
  const recorded = new Map<string, Recorded>();
  for (const [key, entry] of Object.entries(entries)) {
    if (!isRecorded(entry)) throw new JsonFileError('corrupt', file);
    if (key === '__proto__') continue;
    const settled = { sha256: entry.sha256, written: entry.written };
    const prior = entry.prior && { sha256: entry.prior.sha256, written: entry.prior.written };
    recorded.set(key, prior === undefined ? settled : { ...settled, prior });
  }
  return recorded;
}

/** Records or drops each key under the ledger field, keeping every other field as it is. */
function writeRecorded(
  configDir: string,
  field: string,
  updates: Map<string, Recorded | null>,
): void {
  updateJsonFile(
    join(configDir, LEDGER_FILE),
    (current) => {
      const previous = isObject(current[field]) ? current[field] : {};
      const entries = new Map(Object.entries(previous).filter(([, entry]) => isRecorded(entry)));
      for (const [key, update] of updates) {
        if (update === null) entries.delete(key);
        else entries.set(key, update);
      }
      const sorted = [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return { ...current, version: 1, [field]: Object.fromEntries(sorted) };
    },
    { onCorrupt: 'abort' },
  );
}

function isRecorded(value: unknown): value is Recorded {
  return (
    isSettled(value) &&
    (value.prior === undefined || value.prior === null || isSettled(value.prior))
  );
}

function isSettled(value: unknown): value is Settled & Record<string, unknown> {
  return isObject(value) && typeof value.sha256 === 'string' && typeof value.written === 'boolean';
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** sha256 of the value's JSON with object keys sorted at every level. */
function digestOf(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
