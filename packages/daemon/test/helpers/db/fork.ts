/**
 * Fixtures for the two migration tracks (SPEC §3, "Two migration tracks";
 * docs/roadmap/upstream-merge.md 1.4). Every builder takes its migrations from
 * the lists in the tree, never from a literal number, so the starting points
 * grow when a merge brings upstream migrations.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openDatabase, type Db } from '../../../src/db/db.js';
import { MIGRATIONS, type Migration } from '../../../src/db/migrations/index.js';
import { FORK_MIGRATIONS } from '../../../src/db/fork/migrations/index.js';
import {
  FORK_APPLICATION_BASE,
  LEGACY_BASE,
  LEGACY_CEILING,
} from '../../../src/db/fork/counters.js';

export const UPSTREAM_CEILING = MIGRATIONS.at(-1)!.version;
export const FORK_CEILING = FORK_MIGRATIONS.at(-1)!.version;

/**
 * The single-counter list a pre-merge fork build carried: upstream's base up to
 * 52, then fork entry n as migration 52 + n. Only entries the legacy range
 * covers (53 to 67), since the single counter is frozen at 67.
 */
export const LEGACY_MIGRATIONS: Migration[] = [
  ...MIGRATIONS.filter((m) => m.version <= LEGACY_BASE),
  ...FORK_MIGRATIONS.filter((m) => LEGACY_BASE + m.version <= LEGACY_CEILING).map((m) => ({
    ...m,
    version: LEGACY_BASE + m.version,
  })),
];

export type Start =
  | { kind: 'missing' }
  | { kind: 'empty' }
  | { kind: 'official'; version: number }
  | { kind: 'legacy'; version: number }
  | { kind: 'merged'; upstream: number; fork: number };

export function describeStart(start: Start): string {
  switch (start.kind) {
    case 'missing':
      return 'no file';
    case 'empty':
      return 'an empty file';
    case 'official':
      return `official at ${start.version}`;
    case 'legacy':
      return `ours at ${start.version}`;
    case 'merged':
      return `merged at (${start.upstream}, ${start.fork})`;
  }
}

/** Every starting point the tree can build today (plan 1.4). */
export function everyStart(): Start[] {
  const starts: Start[] = [{ kind: 'missing' }, { kind: 'empty' }];
  for (const m of MIGRATIONS.filter((m) => m.version >= LEGACY_BASE))
    starts.push({ kind: 'official', version: m.version });
  for (let version = LEGACY_BASE + 1; version <= LEGACY_CEILING; version++)
    starts.push({ kind: 'legacy', version });
  for (const m of FORK_MIGRATIONS.filter((m) => m.version < FORK_CEILING))
    starts.push({ kind: 'merged', upstream: UPSTREAM_CEILING, fork: m.version });
  // A file of an earlier merged build: upstream entries arrived after it was
  // made, so it sits below the upstream ceiling at any fork counter.
  for (const m of MIGRATIONS.filter(
    (m) => m.version >= LEGACY_BASE && m.version < UPSTREAM_CEILING,
  ))
    for (const f of FORK_MIGRATIONS)
      starts.push({ kind: 'merged', upstream: m.version, fork: f.version });
  return starts;
}

/** A private folder for one test; `remove` deletes it. */
export function scratch(prefix = 'puddle-fork-db-'): { dir: string; file: string; remove(): void } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return {
    dir,
    file: join(dir, 'puddle.db'),
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** Run migrations the way db.ts does, counting in the given header word. */
export function apply(
  db: Database.Database,
  list: readonly Migration[],
  counter: (m: Migration) => [word: 'user_version' | 'application_id', value: number],
): void {
  for (const m of list) {
    db.pragma('foreign_keys = OFF');
    try {
      db.transaction(() => {
        db.exec(m.sql);
        const [word, value] = counter(m);
        db.pragma(`${word} = ${value}`);
      })();
    } finally {
      db.pragma('foreign_keys = ON');
    }
  }
}

export const upstreamCounter = (m: Migration): ['user_version', number] => [
  'user_version',
  m.version,
];
export const forkCounter = (m: Migration): ['application_id', number] => [
  'application_id',
  FORK_APPLICATION_BASE + m.version,
];

/** Build a starting point without the code under test. The handle is closed. */
export function build(file: string, start: Start): void {
  if (start.kind === 'missing') return;
  if (start.kind === 'empty') {
    writeFileSync(file, '');
    return;
  }
  const db = new Database(file);
  try {
    if (start.kind === 'official')
      apply(
        db,
        MIGRATIONS.filter((m) => m.version <= start.version),
        upstreamCounter,
      );
    else if (start.kind === 'legacy')
      apply(
        db,
        LEGACY_MIGRATIONS.filter((m) => m.version <= start.version),
        upstreamCounter,
      );
    else {
      apply(
        db,
        MIGRATIONS.filter((m) => m.version <= start.upstream),
        upstreamCounter,
      );
      apply(
        db,
        FORK_MIGRATIONS.filter((m) => m.version <= start.fork),
        forkCounter,
      );
    }
  } finally {
    db.close();
  }
}

export function counters(file: string): { user_version: number; application_id: number } {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return {
      user_version: db.pragma('user_version', { simple: true }) as number,
      application_id: db.pragma('application_id', { simple: true }) as number,
    };
  } finally {
    db.close();
  }
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

export function tables(db: Database.Database): string[] {
  return (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as Array<{ name: string }>
  ).map(({ name }) => name);
}

interface Column {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}
interface ForeignKey {
  table: string;
  from: string;
  to: string | null;
}

function columns(db: Database.Database, table: string): Column[] {
  return db.pragma(`table_info(${quote(table)})`) as Column[];
}

function foreignKeys(db: Database.Database, table: string): ForeignKey[] {
  return db.pragma(`foreign_key_list(${quote(table)})`) as ForeignKey[];
}

/** Parent tables first, so every reference can name a row that exists. */
function dependencyOrder(db: Database.Database): string[] {
  const all = tables(db);
  const done = new Set<string>();
  const order: string[] = [];
  const visit = (table: string, path: Set<string>) => {
    if (done.has(table) || path.has(table)) return;
    path.add(table);
    for (const fk of foreignKeys(db, table)) if (fk.table !== table) visit(fk.table, path);
    path.delete(table);
    done.add(table);
    order.push(table);
  };
  for (const table of all) visit(table, new Set());
  return order;
}

/** A value for one column, read from its CHECK text and type. */
function valueFor(table: string, column: Column, sql: string): unknown {
  const name = column.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const inList = new RegExp(`(?<![\\w.])${name}\\s+IN\\s*\\(([^)]*)\\)`, 'i').exec(sql);
  if (inList) {
    const first = inList[1]!.split(',')[0]!.trim();
    return first.startsWith("'") ? first.slice(1, -1) : Number(first);
  }
  const text = new RegExp(`CHECK\\s*\\(\\s*${name}\\s*=\\s*'([^']*)'\\s*\\)`, 'i').exec(sql);
  if (text) return text[1];
  const equal = new RegExp(`(?<![\\w.])${name}\\s*=\\s*(\\d+)\\s*\\)`, 'i').exec(sql);
  if (equal) return Number(equal[1]);
  const length = new RegExp(`length\\(\\s*${name}\\s*\\)\\s*=\\s*(\\d+)`, 'i').exec(sql);
  if (length) return 'a'.repeat(Number(length[1]));
  const type = column.type.toUpperCase();
  if (type.includes('INT')) return 1;
  if (type.includes('REAL') || type.includes('FLOA') || type.includes('DOUB')) return 1.5;
  if (type.includes('BLOB')) return Buffer.from(`${table}.${column.name}`);
  return `${table}.${column.name}`;
}

/**
 * Values the CHECK text cannot tell, where a trigger or a cross-column rule
 * decides. Only columns that exist at the start being seeded are used.
 */
const OVERRIDES: Record<string, Record<string, unknown>> = {
  // Migration 043's trigger: only a huddle placement carries a huddle id.
  sessions: { huddle_id: null },
  // Fork F09: a row with a caller sits below its root.
  peer_links: { depth: 1 },
  // Migration 041's triggers read the result as JSON.
  runtime_turns: { result: '{"status":"completed"}' },
  runtime_observations: { terminals: '[]' },
};

/**
 * One row in every table, every column filled. References name the parent's
 * row. A table that already holds a row (a trigger wrote it) keeps that row.
 */
export function seedEveryTable(db: Database.Database): void {
  db.pragma('foreign_keys = ON');
  const seeded = new Map<string, Record<string, unknown>>();
  for (const table of dependencyOrder(db)) {
    const existing = db.prepare(`SELECT * FROM ${quote(table)} LIMIT 1`).get() as
      Record<string, unknown> | undefined;
    if (existing) {
      seeded.set(table, existing);
      continue;
    }
    const sql = (
      db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as {
        sql: string;
      }
    ).sql;
    const row: Record<string, unknown> = {};
    const own = columns(db, table);
    for (const column of own)
      row[column.name] =
        column.name in (OVERRIDES[table] ?? {})
          ? OVERRIDES[table]![column.name]
          : valueFor(table, column, sql);
    for (const fk of foreignKeys(db, table)) {
      if (fk.table === table) {
        // A reference to the same table names this row itself, or nothing.
        const to = fk.to ?? own.find((c) => c.pk === 1)!.name;
        row[fk.from] = own.find((c) => c.name === fk.from)!.notnull ? row[to] : null;
        continue;
      }
      const parent = seeded.get(fk.table);
      if (!parent) throw new Error(`${table}.${fk.from} names ${fk.table}, which has no row`);
      const to = fk.to ?? columns(db, fk.table).find((c) => c.pk === 1)!.name;
      row[fk.from] = parent[to];
    }
    const names = Object.keys(row);
    try {
      db.prepare(
        `INSERT INTO ${quote(table)} (${names.map(quote).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
      ).run(...names.map((name) => row[name]));
    } catch (error) {
      throw new Error(`seeding ${table} failed: ${(error as Error).message}`, { cause: error });
    }
    seeded.set(
      table,
      db.prepare(`SELECT * FROM ${quote(table)} LIMIT 1`).get() as Record<string, unknown>,
    );
  }
  if ((db.pragma('foreign_key_check') as unknown[]).length)
    throw new Error('seeded rows break a reference');
}

export type Rows = Record<string, Array<Record<string, unknown>>>;

export function snapshot(file: string): Rows {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return snapshotOf(db);
  } finally {
    db.close();
  }
}

export function snapshotOf(db: Database.Database): Rows {
  const rows: Rows = {};
  for (const table of tables(db))
    rows[table] = db.prepare(`SELECT * FROM ${quote(table)}`).all() as Array<
      Record<string, unknown>
    >;
  return rows;
}

const canonical = (row: Record<string, unknown>, keys: string[]) =>
  JSON.stringify(
    keys.map((key) => {
      const value = row[key];
      return Buffer.isBuffer(value) ? `blob:${value.toString('hex')}` : value;
    }),
  );

/**
 * Rows of `before` missing from `after`, comparing each table that still
 * exists on the columns both sides hold. A column a later migration dropped
 * cannot be compared, and is named in `dropped`.
 */
export function lostRows(
  before: Rows,
  after: Rows,
): { lost: string[]; dropped: string[]; compared: number } {
  const lost: string[] = [];
  const dropped: string[] = [];
  let compared = 0;
  for (const [table, rows] of Object.entries(before)) {
    if (!rows.length) continue;
    const later = after[table];
    if (!later) {
      lost.push(`${table}: table gone`);
      continue;
    }
    const oldKeys = Object.keys(rows[0]!);
    const newKeys = new Set(later.length ? Object.keys(later[0]!) : oldKeys);
    const keys = oldKeys.filter((key) => newKeys.has(key));
    for (const key of oldKeys) if (!newKeys.has(key)) dropped.push(`${table}.${key}`);
    const remaining = later.map((row) => canonical(row, keys));
    for (const row of rows) {
      compared++;
      const index = remaining.indexOf(canonical(row, keys));
      if (index < 0) lost.push(`${table}: ${canonical(row, keys)}`);
      else remaining.splice(index, 1);
    }
  }
  return { lost, dropped, compared };
}

/** The CHECK clauses of a CREATE statement, each with balanced parentheses. */
function checks(sql: string): string[] {
  const found: string[] = [];
  const pattern = /\bCHECK\s*\(/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(sql))) {
    let depth = 1;
    let i = match.index + match[0].length;
    for (; i < sql.length && depth > 0; i++) {
      if (sql[i] === '(') depth++;
      else if (sql[i] === ')') depth--;
    }
    found.push(sql.slice(match.index, i).replace(/\s+/g, ' '));
  }
  return found.sort();
}

/**
 * The schema as sets: columns with type, not null, default and key, foreign
 * keys, CHECK text, indexes and triggers. Column order is left out on purpose
 * (plan 1.8): the two tracks may add columns in either order.
 */
export function normalisedSchema(db: Database.Database): unknown {
  const schema: Record<string, unknown> = {};
  for (const table of tables(db)) {
    const sql = (
      db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as {
        sql: string;
      }
    ).sql;
    schema[`table ${table}`] = {
      columns: columns(db, table)
        .map((c) => `${c.name} ${c.type} ${c.notnull} ${c.dflt_value} ${c.pk}`)
        .sort(),
      foreignKeys: (
        db.pragma(`foreign_key_list(${quote(table)})`) as Array<Record<string, unknown>>
      )
        .map((fk) => `${fk.from}->${fk.table}.${fk.to} ${fk.on_update} ${fk.on_delete}`)
        .sort(),
      checks: checks(sql),
    };
  }
  for (const row of db
    .prepare(
      "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('index', 'trigger', 'view') ORDER BY type, name",
    )
    .all() as Array<{ type: string; name: string; tbl_name: string; sql: string | null }>)
    schema[`${row.type} ${row.name}`] = `${row.tbl_name} ${row.sql?.replace(/\s+/g, ' ') ?? ''}`;
  return schema;
}

/** The schema a fresh open of this build makes. */
export function freshSchema(): unknown {
  const s = scratch();
  try {
    const db = openDatabase(s.file);
    try {
      return normalisedSchema(db);
    } finally {
      db.close();
    }
  } finally {
    s.remove();
  }
}

/** A child's environment with only what Node needs to start, and no window on Windows. */
export function childEnvironment(): NodeJS.ProcessEnv {
  const keep = ['PATH', 'Path', 'PATHEXT', 'ComSpec', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP'];
  return Object.fromEntries(keep.filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
}

/**
 * Run SQL in a child process in WAL mode with automatic checkpoints off, and
 * end it without closing, so the committed frames stay in `<file>-wal`.
 */
export function writeWithFrames(file: string, sql: string): void {
  const sqlite = createRequire(import.meta.url).resolve('better-sqlite3');
  const code = [
    `const Database = require(${JSON.stringify(sqlite)});`,
    `const db = new Database(${JSON.stringify(file)});`,
    "db.pragma('journal_mode = WAL');",
    "db.pragma('wal_autocheckpoint = 0');",
    `db.exec(${JSON.stringify(sql)});`,
    'process.exit(0);',
  ].join('\n');
  const result = spawnSync(process.execPath, ['-e', code], {
    windowsHide: true,
    env: childEnvironment(),
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (result.status !== 0) throw new Error(`frame writer failed: ${result.stderr}`);
  if (!existsSync(`${file}-wal`) || statSync(`${file}-wal`).size === 0)
    throw new Error('frame writer left no log');
}

/** The file bytes, its log and the header's journal-mode bytes (18 and 19). */
export function fileState(file: string): { main: Buffer; wal: Buffer | null; journal: string } {
  const main = readFileSync(file);
  return {
    main,
    wal: existsSync(`${file}-wal`) ? readFileSync(`${file}-wal`) : null,
    journal: main.length >= 20 ? `${main[18]}/${main[19]}` : 'none',
  };
}

export type { Db };
