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
  if (source.kind === 'development') {
    log(
      `DEVELOPMENT ARCHIVE: bin\\node.exe is Node ${version} from ${source.path}, ` +
        `not the pinned v${NODE_RUNTIME_VERSION}; never publish it`,
    );
  } else {
    if (version !== `v${NODE_RUNTIME_VERSION}`) {
      fail(`${source.path} is Node ${version}, not the pinned v${NODE_RUNTIME_VERSION}`);
    }
    log(
      `staged node ${version} (${source.kind === 'build-machine' ? "the build machine's node.exe" : source.distName}, ` +
        `${(statSync(staged).size / 1e6).toFixed(0)} MB)`,
    );
  }
  return { kind: source.kind, path: source.path, version, abi };
}
