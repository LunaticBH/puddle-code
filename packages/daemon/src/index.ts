#!/usr/bin/env node
import { displayBuildVersion } from '@puddle/shared/node';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROTOCOL_VERSION, daemonRuntimeCapabilities } from '@puddle/shared';
import { disableCurrentDirectorySearch } from '@puddle/shared/node/platform';
import { startDaemon } from './daemon.js';
import { alreadyActiveExit } from './security/control.js';
import { buildForkCapabilities, buildHostCapabilities } from './db/fork/compare.js';

// Inlined by esbuild in release tarballs (scripts/build-tarball.mjs); dev tsc
// builds fall back to reading the adjacent package.json.
declare const __PUDDLED_VERSION__: string | undefined;

function appVersion(): string {
  if (typeof __PUDDLED_VERSION__ !== 'undefined') return __PUDDLED_VERSION__;
  const here = dirname(fileURLToPath(import.meta.url));
  const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')) as {
    version: string;
  };
  return pkg.version;
}

const version = appVersion();

// Passive candidate inspection must precede all daemon setup.
if (process.argv.includes('--host-capabilities')) {
  if (process.argv.length !== 3) throw new Error('--host-capabilities takes no other arguments');
  console.log(JSON.stringify(buildHostCapabilities(version)));
  process.exit(0);
}

// The fork's database pair (docs/roadmap/upstream-merge.md 1.6). Older releases
// do not know this flag, so build-tarball.mjs asks only the daemon it built.
if (process.argv.includes('--fork-capabilities')) {
  if (process.argv.length !== 3) throw new Error('--fork-capabilities takes no other arguments');
  console.log(JSON.stringify(buildForkCapabilities(version)));
  process.exit(0);
}

if (process.argv.includes('--daemon-runtime-capabilities')) {
  if (process.argv.length !== 3)
    throw new Error('--daemon-runtime-capabilities takes no other arguments');
  console.log(JSON.stringify(daemonRuntimeCapabilities(version)));
  process.exit(0);
}

// Must exit before any daemon setup: the CLI probes installs over SSH with
// `puddled --version`, and a probe must never start a daemon as a side effect.
if (process.argv.includes('--version')) {
  console.log(
    `puddled ${displayBuildVersion(version, new URL('./BUILD_VERSION', import.meta.url))} (protocol ${PROTOCOL_VERSION.major}.${PROTOCOL_VERSION.minor})`,
  );
  process.exit(0);
}

// The port is transport plumbing: settable here (--port) or in config.json,
// never surfaced in the UI (design decision 2026-07-13).
const portFlag = process.argv.indexOf('--port');
const port = portFlag !== -1 ? Number(process.argv[portFlag + 1]) : undefined;
if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
  console.error('--port must be an integer between 1 and 65535');
  process.exit(1);
}

// Windows: a name that reaches spawn unresolved never runs from a worktree.
// Terminals and other user programmes restore the search (pty-spawn.ts).
disableCurrentDirectorySearch();

const started: { daemon?: Awaited<ReturnType<typeof startDaemon>> } = {};
let exitRequested = false;
/** A Shut down of a daemon no service manager supervises runs the same close as SIGTERM. */
const exitOnRequest = () => {
  exitRequested = true;
  if (!started.daemon) return;
  console.log('Shut down requested — shutting down (independent runtimes remain running)');
  void started.daemon.stop().then(() => process.exit(0));
};

const daemon = await startDaemon({
  version,
  ...(port !== undefined ? { port } : {}),
  exit: exitOnRequest,
  // Windows only (fork 72): the host-control `shutdown` request. The daemon has
  // stopped as it does on SIGTERM; independent runtimes keep running.
  onShutdown: (error) => {
    if (error !== undefined) {
      console.error(`shutdown requested over host control failed: ${String(error)}`);
      process.exit(1);
    }
    console.log('shutdown requested over host control (independent runtimes remain running)');
    process.exit(0);
  },
}).catch((error: unknown) => {
  // Windows: another process serves this home's host pipe. The status tells a
  // supervisor never to compete, rather than a crash to restart.
  const status = alreadyActiveExit(error);
  if (status === undefined) throw error;
  console.error(`${(error as Error).message}: another process serves this home`);
  process.exit(status);
});
started.daemon = daemon;
console.log(
  `puddled ${displayBuildVersion(version, new URL('./BUILD_VERSION', import.meta.url))} listening on http://127.0.0.1:${daemon.port}`,
);
if (exitRequested) exitOnRequest();

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    console.log(`${signal} received — shutting down (independent runtimes remain running)`);
    void daemon.stop().then(() => process.exit(0));
  });
}
