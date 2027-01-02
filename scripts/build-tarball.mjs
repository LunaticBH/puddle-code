#!/usr/bin/env node
import { buildVersion } from './lib/build-version.mjs';
/**
 * Builds the self-contained puddled release tarball for the CURRENT platform
 * (SPEC §10 "Distribution and bootstrap"). Deliberately no --platform flag:
 * native modules must never be cross-compiled, so each platform's tarball is
 * built on a machine (CI runner) of that platform, where `pnpm install` has
 * just produced correct binaries.
 *
 *   node scripts/build-tarball.mjs [--version X.Y.Z] [--out-dir dist-release] [--stage-only]
 *
 * Tarball tree (size depends on the platform and pinned Node binary):
 *   puddled-v<v>/
 *   ├── puddled            # sh launcher: exec bin/node daemon/puddled.mjs "$@"
 *   ├── puddler            # same pinned Node/native dependencies, independent owner
 *   ├── VERSION
 *   ├── PROTOCOL           # exact major.minor, readable without executing puddled
 *   ├── CONNECTOR_PROTOCOL # remote protocol, display-only in the component inventory
 *   ├── RUNTIME_PROTOCOL   # private daemon/runtime major.minor
 *   ├── HOST_CAPABILITIES.json # passive protocol compatibility declaration
 *   ├── FORK_CAPABILITIES.json # the fork's database pair and fork protocol counter, beside the strict file
 *   ├── DAEMON_RUNTIME_CAPABILITIES.json # explicit daemon adoption support for additional roles
 *   ├── RUNTIME_CAPABILITIES.json # optional runtime roles and their complete contracts
 *   ├── RUNTIME_AGENT_CAPABILITIES.json # agent launch support (model and effort, new conversation ids, account environment), open schema
 *   ├── LICENSE
 *   ├── bin/node           # pinned runtime, nothing else from the Node dist
 *   └── daemon/
 *       ├── puddled.mjs    # esbuild bundle (daemon + shared + hono + ws + zod + yazl)
 *       ├── puddler.mjs    # independent runtime owner, from the same bundle configuration
 *       ├── host-update.mjs # bounded one-shot updater, using the canonical installer
 *       ├── history-worker.mjs # history worker process entry, a sibling of puddled.mjs
 *       ├── install.sh     # the same embedded host installer used by CLI/desktop
 *       ├── host-control.mjs # private control relay and host-only legacy inspection
 *       └── node_modules/  # pruned node-pty, better-sqlite3, bindings, file-uri-to-path
 *
 * On Windows (stage 4 plan, S4-6) the same tree ships as
 * puddled-v<v>-win32-<arch>.zip, written by System32's tar.exe, with no sh
 * launcher and no install.sh: bin\node.exe, bin\puddle-conpty.exe (the ConPTY
 * helper), bin\puddle-hidden.exe (the windowless launcher the logon task and
 * WMI start the supervisor through), daemon\windows-supervisor.mjs (the
 * resident supervisor) and node-pty's win32 prebuilds without debug symbols.
 * Every PE file must be built for the architecture (shared peImage), the smoke
 * tests start bin\node.exe directly and hidden, and the zip's listing is
 * checked against the stage. The archive is an unsigned development build:
 * signing, arm64 and the release matrix are stage 6's. When this machine has
 * neither the pinned Node nor a cached download, `--development-node
 * <node.exe>` names a runtime whose ABI matches the installed native modules,
 * and the output says the archive must never be published.
 *
 *   node scripts/build-tarball.mjs [--development-node <node.exe>] [...]
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { sha256File } from './lib/file-hash.mjs';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

import { archiveTool, developmentNodeArgument, stageNodeRuntime } from './lib/node-runtime.mjs';
import {
  archiveListingProblems,
  hostArchiveLayout,
  stagedLayoutProblems,
  treeFiles,
} from './lib/host-archive/layout.mjs';
import { assertWindowsTreeArch, loadSharedWindowsArch } from './lib/host-archive/windows-arch.mjs';
import { compileConptyHelper } from '../packages/daemon/scripts/build-conpty-helper.mjs';
import { compilePuddleHidden } from '../packages/daemon/scripts/build-puddle-hidden.mjs';
import { smokePuddlang } from './lib/puddlang-smoke.mjs';
import { smokeHuddleWorker } from './lib/huddle-smoke.mjs';
import { smokeHistoryWorker } from './lib/history-worker-smoke.mjs';
import { puddlangEntryPoints } from './lib/puddlang-build.mjs';
import { buildHuddleNative } from './lib/huddle/native.mjs';
import { readReleasePlan, legacyReleasePlan } from './lib/releases/plan.mjs';
import { releaseNotes } from './lib/releases/notes.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};

const version =
  flag('--version') ??
  JSON.parse(readFileSync(join(repoRoot, 'packages/daemon/package.json'), 'utf8')).version;
const displayVersion = buildVersion(repoRoot, version);
const notes = releaseNotes(repoRoot, version);
const protocolSource = readFileSync(join(repoRoot, 'packages/shared/src/protocol.ts'), 'utf8');
const protocolMatch = /PROTOCOL_VERSION\s*=\s*{\s*major:\s*(\d+),\s*minor:\s*(\d+)\s*}/.exec(
  protocolSource,
);
if (protocolMatch === null)
  fail('cannot read PROTOCOL_VERSION from packages/shared/src/protocol.ts');
const protocolVersion = `${protocolMatch[1]}.${protocolMatch[2]}`;
const connectorMatch = /REMOTE_PROTOCOL_VERSION\s*=\s*(\d+)/.exec(
  readFileSync(join(repoRoot, 'packages/shared/src/remote/protocol.ts'), 'utf8'),
);
if (!connectorMatch) fail('cannot read REMOTE_PROTOCOL_VERSION');
const runtimeMatch = /RUNTIME_PROTOCOL_VERSION\s*=\s*{\s*major:\s*(\d+),\s*minor:\s*(\d+)\s*}/.exec(
  readFileSync(join(repoRoot, 'packages/shared/src/runtime/protocol.ts'), 'utf8'),
);
if (!runtimeMatch) fail('cannot read RUNTIME_PROTOCOL_VERSION');
const runtimeProtocol = `${runtimeMatch[1]}.${runtimeMatch[2]}`;
const outDir = resolve(repoRoot, flag('--out-dir') ?? 'dist-release');
const stageOnly = args.includes('--stage-only');

const windows = process.platform === 'win32';
const platform = windows ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux';
if (process.platform !== 'darwin' && process.platform !== 'linux' && !windows) {
  fail(`unsupported build platform ${process.platform}: archives target linux, darwin and win32`);
}
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
const target = `${platform}-${arch}`;
const name = `puddled-v${version}-${target}`;
const stage = join(outDir, 'stage', `puddled-v${version}`);
let developmentNode;
try {
  developmentNode = developmentNodeArgument(args);
} catch (error) {
  fail(error.message);
}
if (developmentNode !== undefined && !windows) fail('--development-node is for Windows builds');
const layout = hostArchiveLayout({ platform, arch, version, notes: notes !== null });
/** The staged runtime, which Windows starts directly (it has no launcher). */
const stagedNode = join(stage, ...layout.node.split('/'));

function fail(message) {
  console.error(`build-tarball: ${message}`);
  process.exit(1);
}

function log(message) {
  console.log(`build-tarball: ${message}`);
}

/* 1 — bundle host processes against the same pinned native packages. */
async function bundleHostProcesses() {
  mkdirSync(join(stage, 'daemon'), { recursive: true });
  await build({
    entryPoints: {
      puddled: join(repoRoot, 'packages/daemon/src/index.ts'),
      puddler: join(repoRoot, 'packages/daemon/src/runtime/index.ts'),
      'host-update': join(repoRoot, 'packages/daemon/src/updates/worker/index.ts'),
      // Started by puddled as a worker process, found beside its bundle
      // (packages/daemon/src/history/worker/entry-path.ts).
      'history-worker': join(repoRoot, 'packages/daemon/src/history/worker/entry.ts'),
      // The resident supervisor the logon task starts: Windows only.
      ...(windows
        ? { 'windows-supervisor': join(repoRoot, 'packages/daemon/src/windows-supervisor.ts') }
        : {}),
    },
    outdir: join(stage, 'daemon'),
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    // Native modules stay external (shipped pruned in daemon/node_modules);
    // ws's optional accelerators must stay unresolved requires it can catch.
    external: ['node-pty', 'better-sqlite3', 'bufferutil', 'utf-8-validate'],
    alias: {
      '@puddle/shared/node/host-control': join(
        repoRoot,
        'packages/shared/src/node/host-control.ts',
      ),
      '@puddle/shared/node/platform': join(repoRoot, 'packages/shared/src/node/platform.ts'),
      '@puddle/shared/node': join(repoRoot, 'packages/shared/src/node/security.ts'),
      '@puddle/shared': join(repoRoot, 'packages/shared/src/index.ts'),
    },
    define: {
      __PUDDLE_BUILD_VERSION__: JSON.stringify(displayVersion),
      __PUDDLED_VERSION__: JSON.stringify(version),
      __PUDDLER_VERSION__: JSON.stringify(version),
      __PUDDLE_RELEASE_NOTES__: JSON.stringify(notes),
      ...(process.env.PUDDLE_REPO_SLUG
        ? { __PUDDLE_REPO_SLUG__: JSON.stringify(process.env.PUDDLE_REPO_SLUG) }
        : {}),
    },
    // Bundled CJS deps keep guarded `require(...)` calls (ws's optional
    // natives); in an ESM bundle `require` must exist for them to fail softly.
    banner: {
      js: "import { createRequire as __puddleCreateRequire } from 'node:module';\nconst require = __puddleCreateRequire(import.meta.url);",
    },
    sourcemap: false,
    minify: false,
    logLevel: 'warning',
  });
  for (const name of [
    'puddled',
    'puddler',
    'host-update',
    'history-worker',
    ...(windows ? ['windows-supervisor'] : []),
  ])
    log(
      `bundled ${name} (${(statSync(join(stage, 'daemon', `${name}.mjs`)).size / 1e6).toFixed(1)} MB)`,
    );
}

/* 2 — copy the two native packages, pruned to their runtime shape. */
function copyNativePackages() {
  const req = createRequire(join(repoRoot, 'packages/daemon/package.json'));
  const dest = join(stage, 'daemon', 'node_modules');

  const pkgRoot = (spec) => dirname(req.resolve(`${spec}/package.json`));

  // node-pty: lib/*.js + package.json + whichever of build/Release (node-gyp,
  // Linux) or prebuilds/<target> (darwin) exists. Loader probes both
  // (lib/utils.js), so this stays correct if Linux prebuilds appear later.
  const pty = pkgRoot('node-pty');
  const ptyDest = join(dest, 'node-pty');
  copyFiltered(join(pty, 'lib'), join(ptyDest, 'lib'), (p) => {
    return !p.endsWith('.js.map') && !p.endsWith('.test.js');
  });
  cpSync(join(pty, 'package.json'), join(ptyDest, 'package.json'));
  const ptyBuild = join(pty, 'build', 'Release');
  const ptyPrebuild = join(pty, 'prebuilds', target);
  if (windows) {
    copyWindowsPty(ptyPrebuild, ptyDest);
  } else if (existsSync(ptyBuild)) {
    cpSync(ptyBuild, join(ptyDest, 'build', 'Release'), { recursive: true, dereference: true });
  } else if (existsSync(ptyPrebuild)) {
    cpSync(ptyPrebuild, join(ptyDest, 'prebuilds', target), {
      recursive: true,
      dereference: true,
    });
  } else {
    fail(`node-pty has neither build/Release nor prebuilds/${target} — run pnpm install here`);
  }
  // The spawn-helper must stay executable (see scripts/fix-node-pty-perms.mjs).
  for (const dir of [join(ptyDest, 'build', 'Release'), join(ptyDest, 'prebuilds', target)]) {
    const helper = join(dir, 'spawn-helper');
    if (existsSync(helper)) chmodSync(helper, 0o755);
  }

  // better-sqlite3: lib + the compiled binding; deps/ (9.8 MB of sqlite
  // source) and src/ are build-time only.
  const bs3 = pkgRoot('better-sqlite3');
  const bs3Dest = join(dest, 'better-sqlite3');
  cpSync(join(bs3, 'lib'), join(bs3Dest, 'lib'), { recursive: true, dereference: true });
  cpSync(join(bs3, 'package.json'), join(bs3Dest, 'package.json'));
  const bs3Node = join(bs3, 'build', 'Release', 'better_sqlite3.node');
  if (!existsSync(bs3Node)) {
    fail('better-sqlite3 has no build/Release/better_sqlite3.node — run pnpm install here');
  }
  mkdirSync(join(bs3Dest, 'build', 'Release'), { recursive: true });
  cpSync(bs3Node, join(bs3Dest, 'build', 'Release', 'better_sqlite3.node'));

  // bindings (better-sqlite3's runtime loader) and its one dependency, whole.
  const bindingsReq = createRequire(join(bs3, 'package.json'));
  for (const small of ['bindings', 'file-uri-to-path']) {
    cpSync(dirname(bindingsReq.resolve(`${small}/package.json`)), join(dest, small), {
      recursive: true,
      dereference: true,
    });
  }
  log('copied pruned native packages');
}

/**
 * node-pty 1.1's Windows binaries are N-API prebuilds, so they load in any
 * Node. Its post-install leaves only build/Release/conpty/ behind, which
 * proves nothing. Debug symbols (most of the size) never ship. winpty stays
 * for Windows builds without ConPTY support.
 */
function copyWindowsPty(ptyPrebuild, ptyDest) {
  if (!existsSync(join(ptyPrebuild, 'conpty.node'))) {
    fail(`node-pty has no prebuilds/${target}/conpty.node — run pnpm install here`);
  }
  copyFiltered(ptyPrebuild, join(ptyDest, 'prebuilds', target), (p) => !p.endsWith('.pdb'));
  if (!existsSync(join(ptyDest, 'prebuilds', target, 'conpty', 'conpty.dll'))) {
    fail('node-pty is missing conpty/conpty.dll — run pnpm install here');
  }
}

/**
 * Windows only: the ConPTY helper and the windowless launcher, compiled into
 * bin\ by the daemon package's own build steps (the .NET Framework compiler).
 */
function compileWindowsHelpers() {
  compileConptyHelper(join(stage, 'bin', 'puddle-conpty.exe'));
  compilePuddleHidden(join(stage, 'bin', 'puddle-hidden.exe'));
  log('compiled bin\\puddle-conpty.exe and bin\\puddle-hidden.exe');
}

/**
 * The staged node.exe must load the better-sqlite3 that pnpm built on this
 * machine, for this process's Node ABI. A pinned runtime of another ABI needs
 * a matching prebuild, which this build never downloads: build with the
 * pinned Node, or name a development runtime of this ABI.
 */
function checkWindowsAbi(runtime) {
  if (runtime.abi !== process.versions.modules) {
    fail(
      `better-sqlite3 was built for Node ABI ${process.versions.modules} (Node ${process.version}), ` +
        `but bin\\node.exe (${runtime.version}) has ABI ${runtime.abi}: build with that Node, ` +
        'or pass --development-node with a node.exe of the same ABI',
    );
  }
}

function copyFiltered(from, to, keep) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, entry.name);
    const dst = join(to, entry.name);
    if (entry.isDirectory()) copyFiltered(src, dst, keep);
    else if (keep(src)) cpSync(src, dst, { dereference: true });
  }
}

/* 4 — launcher, VERSION, PROTOCOL, LICENSE. */
function writeMetadata() {
  // dirname of ~/.puddle/bin/current/puddled resolves THROUGH the `current`
  // symlink, so bin/node is found without readlink -f. install.sh writes
  // ~/.puddle/bin/puddled as an exec wrapper (never a symlink) for this reason.
  for (const [name, entry] of windows
    ? []
    : [
        ['puddled', 'puddled'],
        ['puddler', 'puddler'],
        ['puddle-connector', 'connector'],
      ]) {
    writeFileSync(
      join(stage, name),
      `#!/bin/sh\ndir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nexec "$dir/bin/node" "$dir/daemon/${entry}.mjs" "$@"\n`,
    );
    chmodSync(join(stage, name), 0o755);
  }
  writeFileSync(join(stage, 'BUILD_VERSION'), `${displayVersion}\n`);
  writeFileSync(join(stage, 'VERSION'), `${version}\n`);
  // Local source builds publish the code just compiled, even when the last
  // official tag intentionally retained an older daemon or runtime component.
  const releasePlan = args.includes('--local')
    ? { format: 2, version, components: { frontend: version, daemon: version, runtime: version } }
    : readReleasePlan(repoRoot, version);
  writeFileSync(join(stage, 'release-manifest-v2.json'), JSON.stringify(releasePlan) + '\n');
  writeFileSync(
    join(stage, 'release-manifest.json'),
    JSON.stringify(legacyReleasePlan(releasePlan)) + '\n',
  );
  if (notes !== null) writeFileSync(join(stage, 'RELEASE_NOTES.md'), notes);
  // Read directly by `puddle --version`; an offline inventory must never
  // execute an unknown historical daemon just to discover compatibility.
  writeFileSync(join(stage, 'PROTOCOL'), `${protocolVersion}\n`);
  writeFileSync(join(stage, 'CONNECTOR_PROTOCOL'), `${connectorMatch[1]}\n`);
  writeFileSync(join(stage, 'RUNTIME_PROTOCOL'), `${runtimeProtocol}\n`);
  cpSync(join(repoRoot, 'LICENSE'), join(stage, 'LICENSE'));
  // Nothing on a Windows host runs the sh installer (stage 4 plan, S4-6).
  if (!windows) cpSync(join(repoRoot, 'scripts/install.sh'), join(stage, 'daemon/install.sh'));
  // Ask this newly built executable, never an unknown installed daemon. Consumers
  // read the bounded file without executing a candidate during update preflight.
  const capabilities = execFileSync(...start('puddled', ['--host-capabilities']), {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
    maxBuffer: 32 * 1024,
  });
  if (JSON.parse(capabilities).version !== version) fail('host capability version mismatch');
  writeFileSync(join(stage, 'HOST_CAPABILITIES.json'), capabilities);
  // HOST_CAPABILITIES.json is strict for older readers, so the fork's two
  // migration counters travel in their own file (docs/roadmap/upstream-merge.md 1.6).
  const forkCapabilities = execFileSync(...start('puddled', ['--fork-capabilities']), {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
    maxBuffer: 32 * 1024,
  });
  if (JSON.parse(forkCapabilities).version !== version) fail('fork capability version mismatch');
  writeFileSync(join(stage, 'FORK_CAPABILITIES.json'), forkCapabilities);
  const daemonRoles = execFileSync(...start('puddled', ['--daemon-runtime-capabilities']), {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
    maxBuffer: 32 * 1024,
  });
  if (JSON.parse(daemonRoles).version !== version)
    fail('daemon runtime capability version mismatch');
  writeFileSync(join(stage, 'DAEMON_RUNTIME_CAPABILITIES.json'), daemonRoles);
  const runtimeCapabilities = execFileSync(...start('puddler', ['--runtime-capabilities']), {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
    maxBuffer: 32 * 1024,
  });
  if (JSON.parse(runtimeCapabilities).version !== version)
    fail('runtime capability version mismatch');
  writeFileSync(join(stage, 'RUNTIME_CAPABILITIES.json'), runtimeCapabilities);
  const agentCapabilities = execFileSync(...start('puddler', ['--agent-capabilities']), {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
    maxBuffer: 32 * 1024,
  });
  if (JSON.parse(agentCapabilities).version !== version)
    fail('runtime agent capability version mismatch');
  writeFileSync(join(stage, 'RUNTIME_AGENT_CAPABILITIES.json'), agentCapabilities);
}

/**
 * How to start one of the archive's processes: its sh launcher on POSIX, and
 * bin\node.exe on its bundle on Windows, which has no launcher.
 */
function start(launcher, args) {
  if (!windows) return [join(stage, launcher), args];
  const bundle = launcher === 'puddle-connector' ? 'connector' : launcher;
  return [stagedNode, [join(stage, 'daemon', `${bundle}.mjs`), ...args]];
}

/* 5 — smoke test: a broken bundle, missing banner, or wrong-ABI native dies here. */
function smokeTest() {
  const out = execFileSync(...start('puddled', ['--version']), {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (!out.startsWith(`puddled ${displayVersion} `)) {
    fail(`smoke test failed: unexpected --version output ${JSON.stringify(out)}`);
  }
  const connector = execFileSync(...start('puddle-connector', ['--version']), {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (!connector.startsWith('puddle-connector ')) fail('connector smoke test failed');
  const runtime = execFileSync(...start('puddler', ['--version']), {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (runtime.trim() !== `puddler ${displayVersion} (runtime protocol ${runtimeProtocol})`)
    fail('runtime smoke test failed');
  const updater = execFileSync(stagedNode, [join(stage, 'daemon/host-update.mjs'), '--version'], {
    encoding: 'utf8',
    timeout: 5000,
    maxBuffer: 64 * 1024,
    windowsHide: true,
  });
  if (updater.trim() !== `puddle host updater ${displayVersion}`) fail('updater smoke test failed');
  let history;
  try {
    history = smokeHistoryWorker(join(stage, 'daemon/history-worker.mjs'), stagedNode, {
      cwd: stage,
    });
  } catch (error) {
    fail(error.message);
  }
  log(`history worker smoke test passed: ${history}`);
  log(`smoke test passed: ${out.trim()}; ${connector.trim()}; ${runtime.trim()}`);
  if (windows) smokeTestWindows();
}

/**
 * Windows only: the supervisor's bundle, the windowless launcher relaying its
 * programme's status from a hidden start, and both native modules loading
 * from the staged tree. node-pty's binaries are only loaded, never used to
 * start a terminal, so no console is created.
 */
function smokeTestWindows() {
  const supervisor = execFileSync(
    stagedNode,
    [join(stage, 'daemon/windows-supervisor.mjs'), '--version'],
    { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024, windowsHide: true },
  );
  if (supervisor.trim() !== `puddle-supervisor ${version}`) fail('supervisor smoke test failed');
  const launched = spawnSync(
    join(stage, 'bin', 'puddle-hidden.exe'),
    [stagedNode, '-e', 'process.exit(7)'],
    { stdio: 'ignore', windowsHide: true, timeout: 60_000 },
  );
  if (launched.status !== 7) {
    fail(
      `puddle-hidden.exe smoke test failed: status ${launched.status} (${launched.error ?? ''})`,
    );
  }
  execFileSync(
    stagedNode,
    [
      '-e',
      [
        "const db = new (require('better-sqlite3'))(':memory:');",
        "if (db.prepare('select 1 as one').get().one !== 1) process.exit(2);",
        'db.close();',
        "const { loadNativeModule } = require('node-pty/lib/utils');",
        "for (const name of ['conpty', 'conpty_console_list', 'pty']) loadNativeModule(name);",
      ].join('\n'),
    ],
    { cwd: join(stage, 'daemon'), stdio: 'pipe', timeout: 60_000, windowsHide: true },
  );
  const table = smokeProcessTable(join(stage, 'bin', 'puddle-conpty.exe'));
  log(
    `smoke test passed: ${supervisor.trim()}; puddle-hidden.exe relays status 7; ` +
      `sqlite and conpty load; puddle-conpty.exe reads ${table}`,
  );
}

/**
 * Windows only: the ConPTY helper greets and answers the move dialog's
 * process table request (`processes`, conpty-helper.cs) with a whole table
 * that holds the process that asked, read in full. The asking process is the
 * staged node, which ends the helper by closing its input once answered.
 */
function smokeProcessTable(helper) {
  const script = [
    "const { spawn } = require('node:child_process');",
    "const { createInterface } = require('node:readline');",
    "const child = spawn(process.argv[1], [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });",
    'const fail = (why) => { console.log(why); child.kill(); process.exit(2); };',
    "const timer = setTimeout(() => fail('no answer'), 30000);",
    'let greeted = false;',
    "createInterface({ input: child.stdout }).on('line', (line) => {",
    "  if (!greeted) { greeted = line === 'ready 3'; if (!greeted) fail('greeted ' + line); child.stdin.write('1 processes\\n'); return; }",
    "  if (!line.startsWith('1 ok [')) fail('answered ' + line.slice(0, 80));",
    '  const rows = JSON.parse(line.slice(5));',
    '  const self = rows.find((row) => row.p === process.pid);',
    "  if (!self || self.u || typeof self.c !== 'string' || !self.c.includes('-e')) fail('no full row for the asking process');",
    "  clearTimeout(timer); child.stdin.end(); console.log(rows.length + ' processes');",
    '});',
  ].join('\n');
  const result = spawnSync(stagedNode, ['-e', script, helper], {
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
  });
  if (result.status !== 0) {
    fail(`puddle-conpty.exe process table smoke test failed: ${(result.stdout ?? '').trim()}`);
  }
  return result.stdout.trim();
}

/* 5b — the stage holds exactly its platform's layout, and its PE files the architecture. */
async function checkStage() {
  const problems = stagedLayoutProblems(stage, layout);
  if (problems.length > 0) fail(`staged layout is wrong:\n  ${problems.join('\n  ')}`);
  if (windows) {
    const { peImage } = await loadSharedWindowsArch(repoRoot);
    try {
      log(`${assertWindowsTreeArch(stage, arch, peImage)} PE files are ${arch} or AnyCPU`);
    } catch (error) {
      fail(error.message);
    }
  }
}

/* 6 — tar + checksum. */
async function pack() {
  if (windows) {
    await packWindows();
    return;
  }
  const tarball = join(outDir, `${name}.tar.gz`);
  execFileSync('tar', ['-czf', tarball, '-C', join(outDir, 'stage'), `puddled-v${version}`], {
    // Prevents AppleDouble ._* entries in tarballs built on macOS.
    env: { ...process.env, COPYFILE_DISABLE: '1' },
    windowsHide: true,
  });
  const digest = await sha256File(tarball);
  // sha256sum -c compatible: "<hex>  <filename>".
  writeFileSync(`${tarball}.sha256`, `${digest}  ${name}.tar.gz\n`);
  log(`wrote ${tarball} (${(statSync(tarball).size / 1e6).toFixed(1)} MB)`);
}

/**
 * System32's bsdtar writes a deflated zip from the suffix (-a). It reads its
 * arguments in the ANSI code page, so it runs in the stage's parent with ASCII
 * relative paths only. The listing is checked against the stage and the
 * checksum against the written file.
 */
async function packWindows() {
  const zip = join(outDir, layout.archive);
  rmSync(zip, { force: true });
  const tar = archiveTool('win32');
  const cwd = join(outDir, 'stage');
  execFileSync(tar, ['-a', '-c', '-f', `..\\${layout.archive}`, layout.root], {
    cwd,
    stdio: 'pipe',
    windowsHide: true,
  });
  const listing = execFileSync(tar, ['-t', '-f', `..\\${layout.archive}`], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
  const problems = archiveListingProblems(listing, layout.root, treeFiles(stage));
  if (problems.length > 0) fail(`the zip does not match the stage:\n  ${problems.join('\n  ')}`);
  const digest = await sha256File(zip);
  writeFileSync(`${zip}.sha256`, `${digest}  ${layout.archive}\n`);
  const [recorded] = readFileSync(`${zip}.sha256`, 'utf8').split(/\s+/);
  if (recorded !== (await sha256File(zip))) fail('the zip changed after its checksum was written');
  log(`wrote ${zip} (${(statSync(zip).size / 1e6).toFixed(1)} MB), sha256 ${digest}`);
}

rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
await bundleHostProcesses();
buildHuddleNative(repoRoot, join(stage, 'daemon'));
await build({
  entryPoints: puddlangEntryPoints(repoRoot),
  outdir: join(stage, 'daemon'),
  bundle: true,
  splitting: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  alias: { '@puddle/shared': join(repoRoot, 'packages/shared/src/index.ts') },
});
writeFileSync(join(stage, 'daemon/package.json'), JSON.stringify({ type: 'module' }));
await build({
  entryPoints: [join(repoRoot, 'packages/cli/src/host-control.ts')],
  outfile: join(stage, 'daemon/host-control.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  alias: {
    '@puddle/shared/node/host-control': join(repoRoot, 'packages/shared/src/node/host-control.ts'),
    '@puddle/shared/node/platform': join(repoRoot, 'packages/shared/src/node/platform.ts'),
    '@puddle/shared/node': join(repoRoot, 'packages/shared/src/node/security.ts'),
    '@puddle/shared': join(repoRoot, 'packages/shared/src/index.ts'),
  },
});
await build({
  entryPoints: [join(repoRoot, 'packages/connector/src/index.ts')],
  outfile: join(stage, 'daemon/connector.mjs'),
  define: {
    __PUDDLE_BUILD_VERSION__: JSON.stringify(displayVersion),
    __CONNECTOR_VERSION__: JSON.stringify(version),
  },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  external: ['better-sqlite3', 'bufferutil', 'utf-8-validate'],
  alias: {
    '@puddle/shared/node/host-control': join(repoRoot, 'packages/shared/src/node/host-control.ts'),
    '@puddle/shared/node/platform': join(repoRoot, 'packages/shared/src/node/platform.ts'),
    '@puddle/shared/node': join(repoRoot, 'packages/shared/src/node/security.ts'),
    '@puddle/shared': join(repoRoot, 'packages/shared/src/index.ts'),
    '@puddle/remote-transport': join(repoRoot, 'packages/remote-transport/src/index.ts'),
  },
  banner: {
    js: "import { createRequire as __puddleCreateRequire } from 'node:module';\nconst require = __puddleCreateRequire(import.meta.url);",
  },
});
copyNativePackages();
const runtime = await stageNodeRuntime(repoRoot, stage, target, log, { developmentNode });
if (windows) {
  checkWindowsAbi(runtime);
  compileWindowsHelpers();
}
writeMetadata();
await checkStage();
smokeTest();
await smokePuddlang(stage, stagedNode);
log('puddlang runner smoke test passed');
if (windows) {
  // Huddle owners are refused on Windows hosts (stage 3). Measured during S4-6:
  // the worker replies correctly there but its final `socket.end` callback on
  // the fd 3 pipe never runs, so it does not exit by itself. Not checked here
  // until huddles are ported.
  log('huddle worker smoke test skipped: huddles are refused on Windows hosts');
} else {
  await smokeHuddleWorker(stage, stagedNode);
  log('huddle worker smoke test passed');
}
if (!stageOnly) await pack();
