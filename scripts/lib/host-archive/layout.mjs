import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * The host archive's layout for one platform (SPEC §10 "Distribution and
 * bootstrap", stage 4 plan, S4-6): what `scripts/build-tarball.mjs` must have
 * staged before it packs. The planner is pure, so every OS can check every
 * platform's layout with an injected platform; the build checks its own
 * stage against it.
 *
 * POSIX archives are the tarball they always were: sh launchers, `bin/node`
 * and the embedded `daemon/install.sh`. A Windows archive is a `.zip` with no
 * sh launcher and no `install.sh` (nothing on a Windows host runs either:
 * the supervisor and the installer start `bin\node.exe` directly), plus the
 * ConPTY helper, the windowless launcher and the resident supervisor.
 */

/** Platforms a host archive is built for, each on a machine of that platform. */
export const HOST_ARCHIVE_PLATFORMS = ['linux', 'darwin', 'win32'];

/** Release metadata every archive carries at its root. */
const METADATA = [
  'CONNECTOR_PROTOCOL',
  'DAEMON_RUNTIME_CAPABILITIES.json',
  'FORK_CAPABILITIES.json',
  'HOST_CAPABILITIES.json',
  'LICENSE',
  'PROTOCOL',
  'RUNTIME_AGENT_CAPABILITIES.json',
  'RUNTIME_CAPABILITIES.json',
  'RUNTIME_PROTOCOL',
  'VERSION',
  'release-manifest-v2.json',
  'release-manifest.json',
];

/** The bundles and native packages under `daemon/` on every platform. */
const DAEMON = [
  'daemon/connector.mjs',
  'daemon/history-worker.mjs',
  'daemon/host-control.mjs',
  'daemon/host-update.mjs',
  'daemon/huddle/runner.js',
  'daemon/huddle/sdk.js',
  'daemon/node_modules/better-sqlite3/build/Release/better_sqlite3.node',
  'daemon/node_modules/better-sqlite3/package.json',
  'daemon/node_modules/bindings/package.json',
  'daemon/node_modules/file-uri-to-path/package.json',
  'daemon/node_modules/node-pty/package.json',
  'daemon/package.json',
  'daemon/puddled.mjs',
  'daemon/puddler.mjs',
  'daemon/runner.js',
  'daemon/runtime-api.js',
  'daemon/zod.js',
];

/** The POSIX sh launchers, each running `bin/node` on one bundle. */
export const POSIX_LAUNCHERS = [
  ['puddled', 'puddled'],
  ['puddler', 'puddler'],
  ['puddle-connector', 'connector'],
];

/**
 * The layout of `puddled-v<version>-<platform>-<arch>`. `notes` says whether
 * the release has notes (`RELEASE_NOTES.md` is written only then).
 */
export function hostArchiveLayout({ platform, arch, version, notes = false }) {
  if (!HOST_ARCHIVE_PLATFORMS.includes(platform)) {
    throw new Error(
      `unsupported build platform ${platform}: archives target linux, darwin and win32`,
    );
  }
  if (arch !== 'x64' && arch !== 'arm64') throw new Error(`unsupported architecture ${arch}`);
  if (typeof version !== 'string' || !/^[0-9A-Za-z.+-]+$/.test(version)) {
    throw new Error(`unsupported version ${String(version)}`);
  }
  const windows = platform === 'win32';
  const target = `${platform}-${arch}`;
  const name = `puddled-v${version}-${target}`;
  const node = windows ? 'bin/node.exe' : 'bin/node';
  const launchers = windows ? [] : POSIX_LAUNCHERS.map(([launcher]) => launcher);
  const platformFiles = windows
    ? [
        'bin/puddle-conpty.exe',
        'bin/puddle-hidden.exe',
        'daemon/windows-supervisor.mjs',
        `daemon/node_modules/node-pty/prebuilds/${target}/conpty.node`,
        `daemon/node_modules/node-pty/prebuilds/${target}/conpty/conpty.dll`,
        `daemon/node_modules/node-pty/prebuilds/${target}/conpty_console_list.node`,
        `daemon/node_modules/node-pty/prebuilds/${target}/pty.node`,
      ]
    : ['daemon/install.sh', ...(platform === 'darwin' ? ['daemon/huddle/darwin-containment'] : [])];
  const files = [
    ...METADATA,
    ...(notes ? ['RELEASE_NOTES.md'] : []),
    node,
    ...launchers,
    ...DAEMON,
    ...platformFiles,
  ].sort();
  const forbidden = windows
    ? [...POSIX_LAUNCHERS.map(([launcher]) => launcher), 'bin/node', 'daemon/install.sh']
    : [
        'bin/node.exe',
        'bin/puddle-conpty.exe',
        'bin/puddle-hidden.exe',
        'daemon/windows-supervisor.mjs',
      ];
  return {
    platform,
    arch,
    target,
    name,
    root: `puddled-v${version}`,
    archive: windows ? `${name}.zip` : `${name}.tar.gz`,
    format: windows ? 'zip' : 'tar.gz',
    node,
    launchers,
    files,
    forbidden: forbidden.sort(),
  };
}

/**
 * What a stage lacks or must not hold, as one message per problem: empty
 * when `stage` has the layout's every file and none of its forbidden ones.
 */
export function stagedLayoutProblems(stage, layout, exists = existsSync) {
  const at = (path) => join(stage, ...path.split('/'));
  return [
    ...layout.files.filter((path) => !exists(at(path))).map((path) => `missing ${path}`),
    ...layout.forbidden.filter((path) => exists(at(path))).map((path) => `unexpected ${path}`),
  ];
}

/** Every file under `dir`, as sorted `/`-separated paths relative to it. */
export function treeFiles(dir) {
  const files = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else files.push(relative(dir, path).replaceAll('\\', '/'));
    }
  };
  walk(dir);
  return files.sort();
}

/**
 * How an archive's listing (`tar -t`, one entry per line, directories ending
 * in `/`) differs from the staged files below `root`: empty when it holds
 * exactly those files, each once, and nothing outside `root/`.
 */
export function archiveListingProblems(listing, root, files) {
  const entries = listing
    .split(/\r?\n/)
    .map((line) => line.trim().replaceAll('\\', '/'))
    .filter((line) => line !== '' && !line.endsWith('/'));
  const problems = [];
  const seen = new Set();
  for (const entry of entries) {
    if (!entry.startsWith(`${root}/`)) {
      problems.push(`outside ${root}/: ${entry}`);
      continue;
    }
    const path = entry.slice(root.length + 1);
    if (seen.has(path)) problems.push(`twice: ${path}`);
    seen.add(path);
  }
  const expected = new Set(files);
  for (const path of seen) if (!expected.has(path)) problems.push(`not staged: ${path}`);
  for (const path of files) if (!seen.has(path)) problems.push(`not archived: ${path}`);
  return problems;
}
