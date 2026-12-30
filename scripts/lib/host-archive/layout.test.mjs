import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import {
  archiveListingProblems,
  hostArchiveLayout,
  stagedLayoutProblems,
  treeFiles,
} from './layout.mjs';
import { assertWindowsTreeArch } from './windows-arch.mjs';
import {
  archiveTool,
  developmentNodeArgument,
  NODE_RUNTIME_VERSION,
  windowsNodeSource,
  windowsRuntimeNotice,
} from '../node-runtime.mjs';

// The host archive layout planner (stage 4 plan, S4-6), on every OS with an
// injected platform. The POSIX lists are pinned: a change to them changes
// what every published Linux and macOS archive holds.

const temp = mkdtempSync(join(tmpdir(), 'puddle-host-archive-'));
after(() => rmSync(temp, { recursive: true, force: true }));

const COMMON = [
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
  'release-manifest-v2.json',
  'release-manifest.json',
];

describe('host archive layout', () => {
  it('pins the Linux archive: sh launchers, bin/node and install.sh, as before', () => {
    const layout = hostArchiveLayout({ platform: 'linux', arch: 'x64', version: '1.2.3' });
    assert.equal(layout.name, 'puddled-v1.2.3-linux-x64');
    assert.equal(layout.root, 'puddled-v1.2.3');
    assert.equal(layout.archive, 'puddled-v1.2.3-linux-x64.tar.gz');
    assert.equal(layout.format, 'tar.gz');
    assert.equal(layout.node, 'bin/node');
    assert.deepEqual(layout.launchers, ['puddled', 'puddler', 'puddle-connector']);
    assert.deepEqual(
      layout.files,
      [...COMMON, 'bin/node', 'daemon/install.sh', 'puddle-connector', 'puddled', 'puddler'].sort(),
    );
    assert.deepEqual(layout.forbidden, [
      'bin/node.exe',
      'bin/puddle-conpty.exe',
      'bin/puddle-hidden.exe',
      'daemon/windows-supervisor.mjs',
    ]);
  });

  it('pins the macOS archive, which adds the huddle containment probe', () => {
    const layout = hostArchiveLayout({
      platform: 'darwin',
      arch: 'arm64',
      version: '1.2.3',
      notes: true,
    });
    assert.equal(layout.archive, 'puddled-v1.2.3-darwin-arm64.tar.gz');
    assert.deepEqual(
      layout.files,
      [
        ...COMMON,
        'RELEASE_NOTES.md',
        'bin/node',
        'daemon/huddle/darwin-containment',
        'daemon/install.sh',
        'puddle-connector',
        'puddled',
        'puddler',
      ].sort(),
    );
  });

  it('lays a Windows archive out as a zip with no sh launcher and no install.sh', () => {
    const layout = hostArchiveLayout({ platform: 'win32', arch: 'x64', version: '1.2.3' });
    assert.equal(layout.archive, 'puddled-v1.2.3-win32-x64.zip');
    assert.equal(layout.format, 'zip');
    assert.equal(layout.node, 'bin/node.exe');
    assert.deepEqual(layout.launchers, []);
    assert.deepEqual(
      layout.files,
      [
        ...COMMON,
        'bin/node.exe',
        'bin/puddle-conpty.exe',
        'bin/puddle-hidden.exe',
        'daemon/node_modules/node-pty/prebuilds/win32-x64/conpty.node',
        'daemon/node_modules/node-pty/prebuilds/win32-x64/conpty/conpty.dll',
        'daemon/node_modules/node-pty/prebuilds/win32-x64/conpty_console_list.node',
        'daemon/node_modules/node-pty/prebuilds/win32-x64/pty.node',
        'daemon/windows-supervisor.mjs',
      ].sort(),
    );
    assert.deepEqual(layout.forbidden, [
      'bin/node',
      'daemon/install.sh',
      'puddle-connector',
      'puddled',
      'puddler',
    ]);
    assert.match(
      hostArchiveLayout({ platform: 'win32', arch: 'arm64', version: '1.2.3' }).files.join('\n'),
      /prebuilds\/win32-arm64\/conpty\.node/,
    );
  });

  it('refuses unknown platforms, architectures and versions', () => {
    assert.throws(
      () => hostArchiveLayout({ platform: 'freebsd', arch: 'x64', version: '1' }),
      /unsupported build platform freebsd/,
    );
    assert.throws(
      () => hostArchiveLayout({ platform: 'win32', arch: 'ia32', version: '1' }),
      /unsupported architecture ia32/,
    );
    assert.throws(
      () => hostArchiveLayout({ platform: 'linux', arch: 'x64', version: '../1' }),
      /unsupported version/,
    );
  });

  it('names what a stage lacks and what it must not hold', () => {
    const layout = hostArchiveLayout({ platform: 'win32', arch: 'x64', version: '1.2.3' });
    const present = new Set(
      [...layout.files.filter((path) => path !== 'bin/puddle-hidden.exe'), 'puddled'].map((path) =>
        join('S', ...path.split('/')),
      ),
    );
    assert.deepEqual(
      stagedLayoutProblems('S', layout, (path) => present.has(path)),
      ['missing bin/puddle-hidden.exe', 'unexpected puddled'],
    );
    const complete = new Set(layout.files.map((path) => join('S', ...path.split('/'))));
    assert.deepEqual(
      stagedLayoutProblems('S', layout, (path) => complete.has(path)),
      [],
    );
  });

  it('compares a zip listing with the staged files', () => {
    const files = ['VERSION', 'bin/node.exe'];
    const good = 'puddled-v1/\npuddled-v1/VERSION\r\npuddled-v1/bin/\npuddled-v1/bin/node.exe\n';
    assert.deepEqual(archiveListingProblems(good, 'puddled-v1', files), []);
    assert.deepEqual(
      archiveListingProblems(
        'puddled-v1/VERSION\npuddled-v1/VERSION\nother/x\npuddled-v1/extra\n',
        'puddled-v1',
        files,
      ),
      [
        'twice: VERSION',
        'outside puddled-v1/: other/x',
        'not staged: extra',
        'not archived: bin/node.exe',
      ],
    );
  });

  it('lists a staged tree with / separators', () => {
    const root = join(temp, 'tree');
    mkdirSync(join(root, 'bin'), { recursive: true });
    writeFileSync(join(root, 'bin', 'node.exe'), '');
    writeFileSync(join(root, 'VERSION'), '1\n');
    assert.deepEqual(treeFiles(root), ['VERSION', 'bin/node.exe']);
  });
});

describe('Windows release tree architecture', () => {
  it('accepts native and AnyCPU images and names every stray binary', () => {
    const root = join(temp, 'arch');
    const machines = {
      'bin/node.exe': 'x64',
      'bin/puddle-hidden.exe': 'anycpu',
      'daemon/x.node': 'arm64',
      'daemon/y.dll': 'x86',
      'daemon/z.dll': null,
      'daemon/broken.exe': undefined,
      'daemon/puddled.mjs': 'x86',
    };
    for (const path of Object.keys(machines)) {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), '');
    }
    const peImage = (file) => {
      const path = file.slice(root.length + 1).replaceAll('\\', '/');
      const machine = machines[path];
      return machine === undefined ? null : { machine, signed: false };
    };
    assert.throws(
      () => assertWindowsTreeArch(root, 'x64', peImage),
      (error) =>
        /daemon\/x\.node \(arm64\)/.test(error.message) &&
        /daemon\/y\.dll \(x86\)/.test(error.message) &&
        /daemon\/z\.dll \(another machine\)/.test(error.message) &&
        /daemon\/broken\.exe \(not a PE image\)/.test(error.message) &&
        !/node\.exe|hidden|puddled\.mjs/.test(error.message),
    );
    for (const path of ['daemon/x.node', 'daemon/y.dll', 'daemon/z.dll', 'daemon/broken.exe']) {
      rmSync(join(root, path));
    }
    assert.equal(assertWindowsTreeArch(root, 'x64', peImage), 2);
    assert.throws(
      () => assertWindowsTreeArch(root, 'ia32', peImage),
      /unknown Windows architecture/,
    );
  });
});

describe('the Windows Node runtime', () => {
  const at =
    (...present) =>
    (path) =>
      present.includes(path);
  const base = {
    cacheDir: 'C:\\cache',
    target: 'win32-x64',
    execPath: 'C:\\node\\node.exe',
    platform: 'win32',
  };
  const cached = join('C:\\cache', `node-v${NODE_RUNTIME_VERSION}-win-x64`, 'node.exe');

  it('takes a named development runtime only when asked, then the cache, then the pinned build machine', () => {
    assert.deepEqual(
      windowsNodeSource({
        ...base,
        developmentNode: 'C:\\dev\\node.exe',
        exists: at('C:\\dev\\node.exe', cached),
      }).kind,
      'development',
    );
    assert.equal(windowsNodeSource({ ...base, exists: at(cached) }).kind, 'cache');
    assert.deepEqual(
      windowsNodeSource({ ...base, runningVersion: `v${NODE_RUNTIME_VERSION}`, exists: at() }),
      {
        kind: 'build-machine',
        path: 'C:\\node\\node.exe',
        distName: `node-v${NODE_RUNTIME_VERSION}-win-x64`,
      },
    );
    // Any other running version never stands in for the pinned one.
    assert.deepEqual(windowsNodeSource({ ...base, runningVersion: 'v24.14.1', exists: at() }), {
      kind: 'download',
      path: cached,
      distName: `node-v${NODE_RUNTIME_VERSION}-win-x64`,
    });
    assert.equal(
      windowsNodeSource({
        ...base,
        platform: 'linux',
        runningVersion: `v${NODE_RUNTIME_VERSION}`,
        exists: at(),
      }).kind,
      'download',
    );
  });

  it('refuses a relative or missing development runtime', () => {
    assert.throws(
      () => windowsNodeSource({ ...base, developmentNode: 'node.exe', exists: at('node.exe') }),
      /must be an absolute path/,
    );
    assert.throws(
      () => windowsNodeSource({ ...base, developmentNode: 'C:\\dev\\node.exe', exists: at() }),
      /does not exist/,
    );
  });

  it('marks an archive from the build machine or a named runtime as development only', () => {
    const distName = `node-v${NODE_RUNTIME_VERSION}-win-x64`;
    const pinned = `v${NODE_RUNTIME_VERSION}`;
    const machine = windowsRuntimeNotice(
      { kind: 'build-machine', path: 'C:\\node\\node.exe', distName },
      pinned,
      '80',
    );
    assert.equal(
      machine,
      `DEVELOPMENT ARCHIVE: bin\\node.exe is Node ${pinned} from the build machine's ` +
        'node.exe at C:\\node\\node.exe, not checked against SHASUMS256.txt; never publish it',
    );
    const named = windowsRuntimeNotice(
      { kind: 'development', path: 'C:\\dev\\node.exe', distName },
      'v24.14.1',
      '80',
    );
    assert.equal(
      named,
      'DEVELOPMENT ARCHIVE: bin\\node.exe is Node v24.14.1 from C:\\dev\\node.exe, ' +
        `not the pinned ${pinned}; never publish it`,
    );
    // Only the checksum-verified pinned download, fresh or cached, is release grade.
    for (const kind of ['cache', 'download']) {
      assert.equal(
        windowsRuntimeNotice({ kind, path: 'C:\\cache\\node.exe', distName }, pinned, '80'),
        `staged node ${pinned} (${distName}, 80 MB)`,
      );
    }
  });

  it('refuses --development-node without a path instead of downloading', () => {
    assert.equal(developmentNodeArgument(['--stage-only']), undefined);
    assert.equal(
      developmentNodeArgument(['--development-node', 'C:\\dev\\node.exe']),
      'C:\\dev\\node.exe',
    );
    for (const args of [
      ['--development-node'],
      ['--development-node', '--stage-only'],
      ['--development-node', ''],
    ]) {
      assert.throws(() => developmentNodeArgument(args), /needs a path to node\.exe/);
    }
  });

  it("uses System32's tar on Windows and tar elsewhere", () => {
    assert.equal(archiveTool('linux'), 'tar');
    assert.equal(archiveTool('darwin'), 'tar');
    assert.equal(archiveTool('win32', { SystemRoot: 'D:\\Win' }), 'D:\\Win\\System32\\tar.exe');
    assert.equal(archiveTool('win32', {}), 'C:\\Windows\\System32\\tar.exe');
  });
});
