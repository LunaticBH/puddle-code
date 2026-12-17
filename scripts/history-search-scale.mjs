#!/usr/bin/env node
// The scale measurement of past-chat search (memory and history M9a). Run it
// by hand from the repository root, one run at a time:
//
//   node scripts/history-search-scale.mjs [--rows <n>] [--words <n>]
//     --rows   message rows in the synthetic index (default 5000000)
//     --words  distinct rare words among them (default 1000000)
//
// It builds a synthetic search index with the product's own schema and
// tokenizer, then runs the product's search code on it in this process and
// prints the time of every statement each search runs. A test of 100,000 rows
// proves nothing about a large index: these numbers are the proof, and no
// statement may take more than 250 ms.
//
// The rows: "lorem" is in nine rows of ten, "ipsum" in one of two, "dolor" and
// "sitamet" each in two of five and never in the same row, each row holds two
// of `--words` words named v000000 to v999999 (so v123 starts 1,000 of them),
// and "quuxrare" is in five rows. Rows belong to chat sources whose
// transcripts do not exist, so every read-back finds its source missing: the
// read-back's own statements are bounded by its read counts, not the index.
//
// Everything lies in one temporary folder, which it removes at the end, and a
// bundle folder under the daemon's node_modules (removed too), where
// `better-sqlite3` resolves as it does beside a release. It reads no home,
// account or agent folder and starts no daemon, agent or window.
import { mkdirSync, mkdtempSync, rmSync, statSync, statfsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const MiB = 1024 * 1024;
/** Free space required: the index of the default run is about 1 GiB, with room for its journal. */
const NEEDED_BYTES = 4 * 1024 * MiB;
/** The roadmap's bound on one statement. */
const STATEMENT_MS = 250;
const root = fileURLToPath(new URL('../', import.meta.url));
const daemon = join(root, 'packages/daemon');
const shared = join(root, 'packages/shared/src');

function option(name, fallback, max) {
  const at = process.argv.indexOf(name);
  if (at < 0) return fallback;
  const value = Number(process.argv[at + 1]);
  if (!Number.isInteger(value) || value < 1 || value > max)
    throw new Error(`${name} takes a whole number between 1 and ${max}`);
  return value;
}

const rows = option('--rows', 5_000_000, 20_000_000);
const words = option('--words', 1_000_000, 1_000_000);

const fsStats = statfsSync(tmpdir());
const free = Number(fsStats.bavail) * Number(fsStats.bsize);
if (free < NEEDED_BYTES) {
  console.error(
    `refused: ${Math.floor(free / MiB)} MiB free in the temporary folder, ${NEEDED_BYTES / MiB} MiB needed`,
  );
  process.exit(2);
}

const DRIVER = [
  "import { mkdirSync } from 'node:fs';",
  "import { join } from 'node:path';",
  "import { holdIndex } from './src/history/index/hold.ts';",
  "import { closeOpenIndex } from './src/history/index/handle.ts';",
  "import { searchIndex } from './src/history/index/search.ts';",
  '',
  '/** Rows per source, so a source holds a conversation-sized share. */',
  'const ROWS_PER_SOURCE = 50;',
  'const BATCH = 100_000;',
  'const word = (n) => "v" + String(n).padStart(6, "0");',
  '',
  'export async function fill(o) {',
  '  mkdirSync(join(o.profilesDir, o.profile), { recursive: true });',
  '  const opened = await holdIndex({ profilesDir: o.profilesDir, profile: o.profile });',
  '  if (opened.state !== "ready") throw new Error("index " + opened.state);',
  '  const db = opened.index.db;',
  '  // Speed only while filling: a crash here loses nothing but the run.',
  '  db.pragma("synchronous = OFF");',
  '  db.pragma("cache_size = -262144");',
  '  const sources = Math.ceil(o.rows / ROWS_PER_SOURCE);',
  '  const source = db.prepare(',
  '    "INSERT INTO sources (id, kind, key, agent, ref, account, title, updated, state, dirty) " +',
  "    \"VALUES (?, 'chat', ?, 'claude-code', ?, NULL, NULL, ?, 'live', 0)\");",
  '  const message = db.prepare(',
  '    "INSERT INTO messages (id, source, offset, length, number, record_uuid, role, at) " +',
  '    "VALUES (?, ?, ?, 10, NULL, NULL, ?, ?)");',
  '  const text = db.prepare("INSERT INTO message_text (rowid, text) VALUES (?, ?)");',
  '  const base = Date.UTC(2026, 0, 1);',
  '  db.transaction(() => {',
  '    for (let id = 1; id <= sources; id++) {',
  '      const ref = "00000000-0000-4000-8000-" + String(id).padStart(12, "0");',
  '      source.run(id, String(id), ref, new Date(base + id * 1000).toISOString());',
  '    }',
  '  })();',
  '  for (let start = 1; start <= o.rows; start += BATCH) {',
  '    db.transaction(() => {',
  '      for (let id = start; id < start + BATCH && id <= o.rows; id++) {',
  '        const owner = ((id - 1) % sources) + 1;',
  '        message.run(id, owner, id * 16, id % 2 ? "user" : "assistant",',
  '          new Date(base + id * 1000).toISOString());',
  '        const parts = [];',
  '        if (id % 10 !== 0) parts.push("lorem");',
  '        if (id % 2 === 0) parts.push("ipsum");',
  '        // Two common words that never meet: FTS5 AND would walk both lists (M9a review).',
  '        if (id % 5 < 2) parts.push("dolor");',
  '        else if (id % 5 < 4) parts.push("sitamet");',
  '        parts.push(word(id % o.words), word((id * 7919 + 13) % o.words));',
  '        if (id % Math.floor(o.rows / 5) === 7) parts.push("quuxrare");',
  '        text.run(id, parts.join(" "));',
  '      }',
  '    })();',
  '  }',
  '  db.pragma("synchronous = FULL");',
  '  db.pragma("cache_size = -4096");',
  '  closeOpenIndex();',
  '  return { sources };',
  '}',
  '',
  'export async function search(o, q, conversations) {',
  '  const steps = [];',
  '  const started = performance.now();',
  '  let outcome;',
  '  try {',
  '    const reply = await searchIndex(',
  '      { profilesDir: o.profilesDir, profile: o.profile, q, scope: "all", conversations, limit: 20, hits: 3 },',
  '      { cancelled: false, throwIfCancelled() {} },',
  '      { observe: (step, ms) => steps.push([step, ms]) },',
  '    );',
  '    outcome = (reply.cut ? "cut" : "whole") + (reply.partial ? ", partial" : "") +',
  '      ", " + reply.conversations.length + " chats";',
  '  } catch (error) {',
  '    outcome = "error " + (error.code ?? "unknown");',
  '  }',
  '  return { steps, ms: performance.now() - started, outcome };',
  '}',
  '',
  'export function close() {',
  '  closeOpenIndex();',
  '}',
].join('\n');

const top = mkdtempSync(join(tmpdir(), 'puddle-history-search-scale-'));
const bundle = mkdtempSync(join(daemon, 'node_modules/.history-search-scale-'));
console.log(`temporary folder: ${top}`);
let driver;
let failed = false;
try {
  const alias = {
    '@puddle/shared/node/platform': join(shared, 'node/platform.ts'),
    '@puddle/shared/node/host-control': join(shared, 'node/host-control.ts'),
    '@puddle/shared/node': join(shared, 'node/security.ts'),
    '@puddle/shared': join(shared, 'index.ts'),
  };
  await build({
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    external: ['better-sqlite3'],
    alias,
    banner: {
      js: "import { createRequire as __puddleCreateRequire } from 'node:module';\nconst require = __puddleCreateRequire(import.meta.url);",
    },
    logLevel: 'warning',
    stdin: { contents: DRIVER, resolveDir: daemon, loader: 'ts', sourcefile: 'driver.ts' },
    outfile: join(bundle, 'driver.mjs'),
  });
  driver = await import(pathToFileURL(join(bundle, 'driver.mjs')).href);

  const o = { profilesDir: join(top, 'profiles'), profile: 'abcdef0123', rows, words };
  mkdirSync(o.profilesDir, { recursive: true, mode: 0o700 });
  let started = performance.now();
  const filled = await driver.fill(o);
  const file = join(o.profilesDir, o.profile, 'history', 'index', 'index.sqlite');
  let size = 0;
  try {
    size = statSync(file).size;
  } catch {
    // The index file's place is the product's: its size is only shown.
  }
  console.log(
    `index: ${rows} rows, ${words} rare words, ${filled.sources} sources, ${Math.round(size / MiB)} MiB, built in ${((performance.now() - started) / 1000).toFixed(1)} s`,
  );

  const project = ['1', '2'];
  const cases = [
    ['common word', 'lorem'],
    ['2-character prefix', 'lo'],
    ['3-character prefix', 'lor'],
    ['4-character token starting 1,000 words', 'v123'],
    ['4-character start of the common word', 'lore'],
    ['rare word', 'quuxrare'],
    ['two-word phrase', 'lorem ipsum'],
    ['two common words that never meet', 'dolor sitamet'],
    ['two common words that never meet, the last as a prefix', 'dolor sit'],
    ['two common words that never meet, the last partly typed', 'dolor sita'],
  ];
  const worst = new Map();
  for (const [name, q] of cases) {
    for (const [label, conversations] of [
      ['', null],
      [', project keeping almost nothing', project],
    ]) {
      // The first run opens the index, the second finds it held, as a worker does.
      driver.close();
      for (const pass of ['opened', 'held']) {
        const run = await driver.search(o, q, conversations);
        const steps = new Map();
        for (const [step, ms] of run.steps) {
          const seen = steps.get(step) ?? { count: 0, max: 0 };
          steps.set(step, { count: seen.count + 1, max: Math.max(seen.max, ms) });
          // `probe` and `scan` run until the clock stops them: `stride` is their longest hold.
          if (step !== 'probe' && step !== 'scan')
            worst.set(step, Math.max(worst.get(step) ?? 0, ms));
        }
        const shown = [...steps]
          .map(
            ([step, { count, max }]) =>
              `${step} ${max.toFixed(1)}${count > 1 ? ` (x${count})` : ''}`,
          )
          .join(', ');
        console.log(
          `${name}${label} [${pass}]: ${run.ms.toFixed(0)} ms, ${run.outcome}; ms: ${shown}`,
        );
        if (run.outcome.startsWith('error')) failed = true;
      }
    }
  }
  const over = [...worst].filter(([, ms]) => ms > STATEMENT_MS);
  console.log(
    `longest single statement: ${[...worst].map(([s, ms]) => `${s} ${ms.toFixed(1)}`).join(', ')} ms`,
  );
  console.log(
    'probe and scan are iterated and stopped by the search clock: "stride" is the longest SQLite held the thread between two looks at it',
  );
  if (over.length) {
    failed = true;
    console.log(`OVER ${STATEMENT_MS} ms: ${over.map(([s]) => s).join(', ')}`);
  } else console.log(`every statement under ${STATEMENT_MS} ms`);
} finally {
  try {
    driver?.close();
  } catch {
    // Already closed.
  }
  rmSync(top, { recursive: true, force: true });
  rmSync(bundle, { recursive: true, force: true });
  console.log(`removed ${top}`);
}
process.exitCode = failed ? 1 : 0;
