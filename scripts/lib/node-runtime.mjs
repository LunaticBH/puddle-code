import { execFileSync } from 'node:child_process';
import { sha256File } from './file-hash.mjs';
import {
  chmodSync,
  cpSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { isAbsolute, join, win32 } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** Shared by the standalone CLI and daemon distributions. */
export const NODE_RUNTIME_VERSION = '22.21.1';
const fail = (message) => {
  throw new Error(message);
};

/** Fetch and cache the pinned runtime; ship only bin/node. */
export async function stageNodeRuntime(repoRoot, stage, target, log = console.log, options = {}) {
  const cacheDir = join(repoRoot, 'node_modules', '.cache', 'puddle-node-runtime');
  if (target.startsWith('win32-')) {
    return stageWindowsNodeRuntime(cacheDir, stage, target, log, options);
  }
  const distName = `node-v${NODE_RUNTIME_VERSION}-${target}`;
  const cachedNode = join(cacheDir, distName, 'bin', 'node');

  if (!existsSync(cachedNode)) {
    mkdirSync(cacheDir, { recursive: true });
    const base = `https://nodejs.org/dist/v${NODE_RUNTIME_VERSION}`;
    const tarName = `${distName}.tar.gz`;
    const tarPath = join(cacheDir, tarName);
    log(`downloading ${base}/${tarName}`);
    const res = await fetch(`${base}/${tarName}`);
    if (!res.ok || res.body === null) fail(`node download failed: HTTP ${res.status}`);
    await pipeline(Readable.fromWeb(res.body), createWriteStream(tarPath));

    const sums = await (await fetch(`${base}/SHASUMS256.txt`)).text();
    const expected = sums
      .split('\n')
      .find((line) => line.endsWith(`  ${tarName}`))
      ?.split(/\s+/)[0];
    if (expected === undefined) fail(`SHASUMS256.txt has no entry for ${tarName}`);
    const actual = await sha256File(tarPath);
    if (actual !== expected) fail(`checksum mismatch for ${tarName}`);

    execFileSync('tar', ['-xzf', tarPath, '-C', cacheDir, `${distName}/bin/node`], {
      windowsHide: true,
    });
    rmSync(tarPath);
  }

  mkdirSync(join(stage, 'bin'), { recursive: true });
  cpSync(cachedNode, join(stage, 'bin', 'node'));
  chmodSync(join(stage, 'bin', 'node'), 0o755);
  log(`staged node v${NODE_RUNTIME_VERSION} (${(statSync(cachedNode).size / 1e6).toFixed(0)} MB)`);
}

/**
 * The archive builders' own tar. On Windows this is System32's bsdtar by
 * absolute path, which writes a zip from the suffix (`-a`): Git Bash's GNU tar
 * would read `C:\...` as host:path.
 */
export function archiveTool(platform = process.platform, env = process.env) {
  if (platform !== 'win32') return 'tar';
  return win32.join(env.SystemRoot ?? env.WINDIR ?? 'C:\\Windows', 'System32', 'tar.exe');
}

/**
 * Which `node.exe` a Windows archive ships (stage 4 plan, S4-6), in order:
 *
 * - `developmentNode`, an explicit `--development-node <node.exe>`: a
 *   development archive whose runtime is not the pinned one, stated as such
 *   in the build's output. Never chosen implicitly.
 * - The cached pinned download, when an earlier build left one.
 * - The build machine's own `node.exe` when its version is the pinned one.
 *   Its bytes are not checked against nodejs.org's SHASUMS256.txt (it may be
 *   a local or patched build), so like `developmentNode` it makes a
 *   development archive, stated as such in the output.
 * - Otherwise the pinned download from nodejs.org, checked against its
 *   SHASUMS256.txt.
 */
export function windowsNodeSource({
  cacheDir,
  target,
  developmentNode,
  execPath = process.execPath,
  runningVersion = process.version,
  platform = process.platform,
  exists = existsSync,
}) {
  const distName = `node-v${NODE_RUNTIME_VERSION}-${target.replace(/^win32-/, 'win-')}`;
  if (developmentNode !== undefined) {
    if (!win32.isAbsolute(developmentNode) && !isAbsolute(developmentNode)) {
      fail(`--development-node must be an absolute path to node.exe: ${developmentNode}`);
    }
    if (!exists(developmentNode)) fail(`--development-node ${developmentNode} does not exist`);
    return { kind: 'development', path: developmentNode, distName };
  }
  const cached = join(cacheDir, distName, 'node.exe');
  if (exists(cached)) return { kind: 'cache', path: cached, distName };
  if (platform === 'win32' && runningVersion === `v${NODE_RUNTIME_VERSION}`) {
    return { kind: 'build-machine', path: execPath, distName };
  }
  return { kind: 'download', path: cached, distName };
}

/**
 * The value of `--development-node` in the build's arguments, or undefined
 * when the flag is absent. A flag without a path (the last argument, or
 * followed by another flag) is refused rather than read as absent: that would
 * silently fall through to a download the flag exists to avoid.
 */
export function developmentNodeArgument(args) {
  const i = args.indexOf('--development-node');
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (value === undefined || value === '' || value.startsWith('--')) {
    fail('--development-node needs a path to node.exe');
  }
  return value;
}

/**
 * The build's line about the staged Windows runtime. Only a checksum-verified
 * pinned download (fresh or cached) makes a release-grade archive; a named
 * development runtime or the build machine's own node.exe makes a development
 * archive, said so with its source path.
 */
export function windowsRuntimeNotice(source, version, megabytes) {
  if (source.kind === 'development' || source.kind === 'build-machine') {
    const origin = source.kind === 'build-machine' ? "the build machine's node.exe at " : '';
    const why =
      source.kind === 'development'
        ? `not the pinned v${NODE_RUNTIME_VERSION}`
        : 'not checked against SHASUMS256.txt';
    return (
      `DEVELOPMENT ARCHIVE: bin\\node.exe is Node ${version} from ${origin}${source.path}, ` +
      `${why}; never publish it`
    );
  }
  return `staged node ${version} (${source.distName}, ${megabytes} MB)`;
}

/**
 * Node publishes Windows builds as `node-v<V>-win-<arch>.zip`. Only node.exe
 * ships, copied byte for byte so its Authenticode signature stays valid.
 * Returns the source and the staged runtime's version, so the build can
 * state a development runtime and check the native modules' ABI.
 */
async function stageWindowsNodeRuntime(cacheDir, stage, target, log, options) {
  const source = windowsNodeSource({
    cacheDir,
    target,
    developmentNode: options.developmentNode,
  });
  if (source.kind === 'download') {
    mkdirSync(cacheDir, { recursive: true });
    const base = `https://nodejs.org/dist/v${NODE_RUNTIME_VERSION}`;
    const zipName = `${source.distName}.zip`;
    const zipPath = join(cacheDir, zipName);
    log(`downloading ${base}/${zipName}`);
    const res = await fetch(`${base}/${zipName}`);
    if (!res.ok || res.body === null) fail(`node download failed: HTTP ${res.status}`);
    await pipeline(Readable.fromWeb(res.body), createWriteStream(zipPath));

    const sums = await (await fetch(`${base}/SHASUMS256.txt`)).text();
    const expected = sums
      .split('\n')
      .find((line) => line.endsWith(`  ${zipName}`))
      ?.split(/\s+/)[0];
    if (expected === undefined) fail(`SHASUMS256.txt has no entry for ${zipName}`);
    const actual = await sha256File(zipPath);
    if (actual !== expected) fail(`checksum mismatch for ${zipName}`);

    execFileSync(
      archiveTool('win32'),
      ['-xf', zipPath, '-C', cacheDir, `${source.distName}/node.exe`],
      { windowsHide: true },
    );
    rmSync(zipPath);
  }
  mkdirSync(join(stage, 'bin'), { recursive: true });
  const staged = join(stage, 'bin', 'node.exe');
  cpSync(source.path, staged);
  const version = execFileSync(staged, ['--version'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
  }).trim();
  const abi = execFileSync(staged, ['-p', 'process.versions.modules'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
  }).trim();
  if (source.kind !== 'development' && version !== `v${NODE_RUNTIME_VERSION}`) {
    fail(`${source.path} is Node ${version}, not the pinned v${NODE_RUNTIME_VERSION}`);
  }
  log(windowsRuntimeNotice(source, version, (statSync(staged).size / 1e6).toFixed(0)));
  return { kind: source.kind, path: source.path, version, abi };
}
