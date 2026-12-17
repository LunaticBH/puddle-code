#!/usr/bin/env node
// The full-size event-loop delay measurement of the memory and history roadmap,
// section 4.3 (M8b). Run it by hand from the repository root:
//
//   node packages/daemon/scripts/history-loop-delay.mjs [options]
//     --transcripts-mib <n>  synthetic transcripts to index (default 2048)
//     --export-mib <n>       the synthetic export's conversations.json (default 1024)
//
// It writes the synthetic transcripts and a synthetic Claude app export into a
// temporary folder it names, runs an import of the export and then an index
// build of both in the real history worker, then searches (M9a), and prints the
// event-loop delay of this thread, the daemon side, during each. A demand
// window lasts 120 s, so a build longer than that demands again each time a
// window closes until the index is caught up, and prints how many windows it took.
//
// Everything it writes is synthetic and lies in its own temporary folder, which
// it removes at the end, and in a bundle folder under the daemon's
// node_modules (removed too), where the worker's `better-sqlite3` resolves as it
// does beside a release. It reads no home, account or agent folder. It checks
// the free space first and refuses below `FREE_MARGIN_BYTES` beyond what it
// will write. It starts no daemon, no agent and no window.
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const MiB = 1024 * 1024;
/** Free space required beyond what the run writes: the index's journal and the system's own needs. */
const FREE_MARGIN_BYTES = 4 * 1024 * MiB;
const daemon = fileURLToPath(new URL('../', import.meta.url));
const shared = join(daemon, '../shared/src');

function option(name, fallback) {
  const at = process.argv.indexOf(name);
  if (at < 0) return fallback;
  const value = Number(process.argv[at + 1]);
  if (!Number.isInteger(value) || value < 1 || value > 64 * 1024) {
    throw new Error(`${name} takes a whole number of MiB between 1 and 65536`);
  }
  return value;
}

const transcriptBytes = option('--transcripts-mib', 2048) * MiB;
const exportBytes = option('--export-mib', 1024) * MiB;

// The run writes the transcripts, the export, the archive the import makes
// (about the export's size) and the index (at most the text of both).
const needed = 2 * transcriptBytes + 3 * exportBytes + FREE_MARGIN_BYTES;
const fsStats = statfsSync(tmpdir());
const free = Number(fsStats.bavail) * Number(fsStats.bsize);
if (free < needed) {
  console.error(
    `refused: ${Math.floor(free / MiB)} MiB free in the temporary folder, ` +
      `${Math.ceil(needed / MiB)} MiB needed (the run's files and a ${FREE_MARGIN_BYTES / MiB} MiB margin)`,
  );
  process.exit(2);
}

// The driver runs the product's modules, bundled from source as the tests do.
const DRIVER = [
  "import { monitorEventLoopDelay } from 'node:perf_hooks';",
  "import { createWriteStream } from 'node:fs';",
  "import { rename } from 'node:fs/promises';",
  "import { join } from 'node:path';",
  "import { Readable } from 'node:stream';",
  "import { setTimeout as sleep } from 'node:timers/promises';",
  "import { ZipFile } from 'yazl';",
  "import { HistoryWorkers } from './src/history/worker/pool.ts';",
  "import { HistoryImportService } from './src/history/import/service.ts';",
  "import { HistoryIndexService } from './src/history/index/service.ts';",
  "import { HistorySearch } from './src/history/search-service.ts';",
  "import { chat } from './test/helpers/history-archive.ts';",
  "import { ClaudeTranscriptBuilder, textBlock } from './test/helpers/claude-transcript.ts';",
  '',
  'const RESOLUTION_MS = 5;',
  '/** Demand windows the build may take before the run gives up: two hours of 120 s windows. */',
  'const MAX_WINDOWS = 60;',
  '/** What the search phase types: the roadmap names "th", the others are a common word and a phrase. */',
  'const SEARCHES = ["th", "lorem", "question 5"];',
  'async function phase(work) {',
  '  const histogram = monitorEventLoopDelay({ resolution: RESOLUTION_MS });',
  '  histogram.enable();',
  '  const started = performance.now();',
  '  await sleep(RESOLUTION_MS * 4);',
  '  const result = await work();',
  '  await sleep(RESOLUTION_MS * 4);',
  '  histogram.disable();',
  '  const late = (ns) => Math.max(0, ns / 1e6 - RESOLUTION_MS);',
  '  return {',
  '    result,',
  '    seconds: (performance.now() - started) / 1000,',
  '    p50Ms: late(histogram.percentile(50)),',
  '    p99Ms: late(histogram.percentile(99)),',
  '    maxMs: late(histogram.max),',
  '    samples: histogram.count,',
  '  };',
  '}',
  '',
  'const refFor = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");',
  '',
  '/** Synthetic transcripts of about `bytes`, as copies of one 2 MiB template under new names. */',
  'export function writeTranscripts(dir, bytes, write) {',
  '  const template = new ClaudeTranscriptBuilder(refFor(1));',
  '  for (let i = 0; i < 1000; i++) {',
  '    template.user("question " + i + " " + "lorem ipsum dolor sit amet ".repeat(20));',
  '    template.assistant([textBlock("answer " + i + " " + "consectetur adipiscing elit ".repeat(20))]);',
  '  }',
  '  const text = template.jsonl();',
  '  const files = Math.max(1, Math.ceil(bytes / Buffer.byteLength(text)));',
  '  const refs = [];',
  '  for (let n = 1; n <= files; n++) {',
  '    write(join(dir, refFor(n) + ".jsonl"), text.replaceAll(refFor(1), refFor(n)));',
  '    refs.push(refFor(n));',
  '  }',
  '  return { refs, bytes: files * Buffer.byteLength(text) };',
  '}',
  '',
  '/** A synthetic export whose conversations.json is about `bytes`, streamed into a stored ZIP. */',
  'export async function writeExport(path, bytes) {',
  '  let written = 0;',
  '  let n = 0;',
  '  const body = Readable.from((function* () {',
  '    yield Buffer.from("[");',
  '    while (written < bytes) {',
  '      n += 1;',
  '      const text = JSON.stringify(chat(n, { messages: 40, title: "Synthetic chat " + n,',
  '        text: (i) => "synthetic message " + i + " " + "sed do eiusmod tempor ".repeat(60) }));',
  '      written += Buffer.byteLength(text) + 1;',
  '      yield Buffer.from((n > 1 ? "," : "") + text);',
  '    }',
  '    yield Buffer.from("]");',
  '  })());',
  '  const zip = new ZipFile();',
  '  zip.addReadStream(body, "conversations.json", { compress: false });',
  '  zip.end();',
  '  await new Promise((resolve, reject) => {',
  '    const out = createWriteStream(path);',
  '    zip.outputStream.pipe(out).on("close", resolve).on("error", reject);',
  '  });',
  '  return { chats: n, bytes: written };',
  '}',
  '',
  'export async function measure(o) {',
  '  const workers = new HistoryWorkers({ entry: o.entry });',
  '  const imports = new HistoryImportService({',
  '    workers, profilesDir: o.profilesDir, admission: async () => {},',
  '  });',
  '  const rows = o.refs.map((ref, i) => ({',
  '    id: i + 1, agent_type: "claude-code", agent_session_ref: ref, native_cwd: o.projectDir,',
  '    native_title: null, preferred_account_id: 1, native_updated_at: "2026-12-16T12:00:00.000Z",',
  '  }));',
  '  const index = new HistoryIndexService({',
  '    profilesDir: o.profilesDir,',
  '    workers,',
  '    catalogue: {',
  '      conversations: { indexPage: (profile, after, limit) =>',
  '        profile === o.profile ? rows.filter((row) => row.id > after).slice(0, limit) : [] },',
  '      accounts: { list: (profile) => profile === o.profile',
  '        ? [{ id: 1, agent_type: "claude-code", config_dir: o.configDir }] : [] },',
  '      hasTranscript: (agent) => agent === "claude-code",',
  '      home: o.home, daemonCwd: o.home, profilesDir: o.profilesDir,',
  '    },',
  '    recent: () => [],',
  '    profileExists: (id) => id === o.profile,',
  '  });',
  '  try {',
  '    const idle = await phase(() => sleep(1000));',
  '    const staged = await imports.createStaging(o.profile);',
  '    const part = join(staged.dir, "export.zip");',
  '    await rename(o.zip, part);',
  '    const imported = await phase(() => imports.run(o.profile, staged.id, { parts: [part], account: null }));',
  '    // A window closes 120 s after its demand, cut or not: a full build takes several,',
  '    // each opened by a new demand once the last has closed, as a search typed again would.',
  '    let windows = 0;',
  '    const built = await phase(async () => {',
  '      do {',
  '        windows += 1;',
  '        index.demand(o.profile);',
  '        await index.settled();',
  '      } while (index.coverage(o.profile).stopped === "window_closed" && windows < MAX_WINDOWS);',
  '    });',
  '    // Searches over the built corpus (M9a), one after the other, as typing would send them.',
  '    const search = new HistorySearch({',
  '      profilesDir: o.profilesDir, workers, index,',
  '      sessions: { linkedPlacements: () => new Map(), projectConversations: () => [] },',
  '    });',
  '    const answers = {};',
  '    const searched = await phase(async () => {',
  '      for (const q of SEARCHES) {',
  '        for (let i = 0; i < 5; i++) {',
  '          const reply = await search.search(o.profile, { q, scope: "all", limit: 20 });',
  '          answers[q] = { conversations: reply.conversations.length, cut: reply.cut, partial: reply.partial };',
  '        }',
  '      }',
  '    });',
  '    await search.close();',
  '    return { idle, imported, built, windows, searched, answers, coverage: index.coverage(o.profile) };',
  '  } finally {',
  '    await index.close();',
  '    await imports.drain();',
  '    await workers.drain();',
  '  }',
  '}',
].join('\n');

const top = mkdtempSync(join(tmpdir(), 'puddle-history-loop-delay-'));
const bundle = mkdtempSync(join(daemon, 'node_modules/.history-loop-delay-'));
console.log(`temporary folder: ${top}`);
try {
  const alias = {
    '@puddle/shared/node/platform': join(shared, 'node/platform.ts'),
    '@puddle/shared/node/host-control': join(shared, 'node/host-control.ts'),
    '@puddle/shared/node': join(shared, 'node/security.ts'),
    '@puddle/shared': join(shared, 'index.ts'),
  };
  const common = {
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
  };
  await build({
    ...common,
    stdin: { contents: DRIVER, resolveDir: daemon, loader: 'ts', sourcefile: 'driver.ts' },
    outfile: join(bundle, 'driver.mjs'),
  });
  await build({
    ...common,
    entryPoints: { 'history-worker': join(daemon, 'src/history/worker/entry.ts') },
    outdir: bundle,
    outExtension: { '.js': '.mjs' },
  });
  const driver = await import(pathToFileURL(join(bundle, 'driver.mjs')).href);

  const profile = randomBytes(5).toString('hex');
  const profilesDir = join(top, 'profiles');
  const configDir = join(profilesDir, profile, 'accounts', 'claude-code', 'synthetic');
  const projectKey = 'synthetic-project';
  const transcriptsDir = join(configDir, 'projects', projectKey);
  mkdirSync(transcriptsDir, { recursive: true, mode: 0o700 });
  const home = join(top, 'home');
  const projectDir = join(top, 'work', 'project');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  mkdirSync(projectDir, { recursive: true, mode: 0o700 });

  let started = performance.now();
  const corpus = driver.writeTranscripts(transcriptsDir, transcriptBytes, (path, text) =>
    writeFileSync(path, text, { mode: 0o600 }),
  );
  console.log(
    `wrote ${corpus.refs.length} transcripts, ${Math.round(corpus.bytes / MiB)} MiB, in ${((performance.now() - started) / 1000).toFixed(1)} s`,
  );
  started = performance.now();
  const zip = join(top, 'export.zip');
  const made = await driver.writeExport(zip, exportBytes);
  console.log(
    `wrote an export of ${made.chats} chats, conversations.json ${Math.round(made.bytes / MiB)} MiB, in ${((performance.now() - started) / 1000).toFixed(1)} s`,
  );

  const result = await driver.measure({
    entry: join(bundle, 'history-worker.mjs'),
    profilesDir,
    profile,
    configDir,
    projectDir,
    home,
    zip,
    refs: corpus.refs,
  });
  const show = (name, d) =>
    `${name}: ${d.seconds.toFixed(1)} s, p50 ${d.p50Ms.toFixed(1)} ms, p99 ${d.p99Ms.toFixed(1)} ms, max ${d.maxMs.toFixed(1)} ms (${d.samples} samples)`;
  console.log(show('idle', result.idle));
  console.log(`${show('import', result.imported)}, ended ${result.imported.result.status}`);
  console.log(
    `${show('index build', result.built)}, ${result.windows} demand window(s), ${result.coverage.caughtUp} of ${result.coverage.known} sources caught up, ${result.coverage.stopped}`,
  );
  console.log(
    `${show('search', result.searched)}, ${Object.entries(result.answers)
      .map(
        ([q, a]) =>
          `${JSON.stringify(q)} ${a.conversations} chats${a.cut ? ' cut' : ''}${a.partial ? ' partial' : ''}`,
      )
      .join(', ')}`,
  );
  console.log('gate: p99 under 16 ms and max under 50 ms, less the idle p50 of timer granularity');
} finally {
  rmSync(top, { recursive: true, force: true });
  rmSync(bundle, { recursive: true, force: true });
  console.log(`removed ${top}`);
}
