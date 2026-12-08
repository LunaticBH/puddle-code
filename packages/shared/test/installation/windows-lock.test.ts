import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import {
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { system32Path } from '../../src/node/environment.js';
import {
  acquireWindowsInstallLock,
  WINDOWS_EXCLUSIVE_OPEN,
  WindowsInstallLockBusyError,
} from '../../src/node/installation/windows/lock.js';
import {
  nodeSelectorFs,
  publishSelector,
  readSelector,
  type SelectorFs,
} from '../../src/node/installation/windows/selector.js';

/**
 * The S4-5 primitives on a real NTFS volume, in temporary homes. Every child
 * is a hidden Node process this file stops itself.
 */
const windows = process.platform === 'win32';
const temporary: string[] = [];
const children: ChildProcess[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, 'exit');
    }
  }
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

function home(): string {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'puddle-install-lock-')));
  temporary.push(parent);
  const made = join(parent, '.puddle');
  mkdirSync(join(made, 'bin', 'versions'), { recursive: true });
  return made;
}

function generation(made: string, name: string): string {
  const path = join(made, 'bin', 'versions', name);
  mkdirSync(path);
  return path;
}

/** A hidden Node child that holds the lock file open with the exclusive flag until killed. */
async function holder(lockFile: string): Promise<ChildProcess> {
  const child = spawn(
    process.execPath,
    [
      '-e',
      `const fs = require('node:fs');
       fs.openSync(process.argv[1], fs.constants.O_RDWR | fs.constants.O_CREAT | ${WINDOWS_EXCLUSIVE_OPEN});
       process.stdout.write('held\\n');
       setInterval(() => {}, 1000);`,
      lockFile,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true },
  );
  children.push(child);
  const [chunk] = (await once(child.stdout!, 'data')) as [Buffer];
  expect(chunk.toString()).toBe('held\n');
  return child;
}

/** A second hidden Node process trying the same open: exit 75 when it is refused with EBUSY. */
function contender(lockFile: string): number | null {
  return spawnSync(
    process.execPath,
    [
      '-e',
      `const fs = require('node:fs');
       try { fs.closeSync(fs.openSync(process.argv[1], fs.constants.O_RDWR | ${WINDOWS_EXCLUSIVE_OPEN})); }
       catch (error) { process.exit(error.code === 'EBUSY' ? 75 : 1); }`,
      lockFile,
    ],
    { stdio: 'ignore', windowsHide: true, timeout: 30_000 },
  ).status;
}

it.skipIf(windows)('refuses the Windows lock off Windows', () => {
  expect(() => acquireWindowsInstallLock('/tmp/none')).toThrow('Windows only');
});

describe.runIf(windows)('the Windows install lock', () => {
  it('still gets EBUSY from libuv for a second open, a plain read included (pinned)', () => {
    const file = join(home(), 'bin', 'pinned');
    const fd = openSync(file, constants.O_RDWR | constants.O_CREAT | WINDOWS_EXCLUSIVE_OPEN);
    try {
      expect(() => openSync(file, 'r')).toThrow(expect.objectContaining({ code: 'EBUSY' }));
      expect(() => openSync(file, constants.O_RDWR | WINDOWS_EXCLUSIVE_OPEN)).toThrow(
        expect.objectContaining({ code: 'EBUSY' }),
      );
    } finally {
      closeSync(fd);
    }
    closeSync(openSync(file, 'r'));
  });

  it('is refused while another process holds it, and freed when that holder is killed', async () => {
    const made = home();
    const lockFile = join(made, 'bin', '.install-lock');
    const first = await holder(lockFile);
    expect(contender(lockFile)).toBe(75);
    const waits: number[] = [];
    expect(() =>
      acquireWindowsInstallLock(made, { attempts: 3, wait: (ms) => waits.push(ms) }),
    ).toThrow(WindowsInstallLockBusyError);
    expect(waits).toEqual([100, 100]);
    const killed = spawnSync(system32Path('taskkill.exe'), ['/F', '/PID', String(first.pid)], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 30_000,
    });
    expect(killed.status).toBe(0);
    if (first.exitCode === null) await once(first, 'exit');
    const lock = acquireWindowsInstallLock(made);
    expect(contender(lockFile)).toBe(75);
    lock.release();
    lock.release();
    expect(lock.released).toBe(true);
    expect(contender(lockFile)).toBe(0);
    // Never unlinked.
    expect(lstatSync(lockFile).isFile()).toBe(true);
  });

  it('refuses a junction, a directory and a file with contents at the lock', () => {
    const junction = home();
    symlinkSync(
      join(junction, 'bin', 'versions'),
      join(junction, 'bin', '.install-lock'),
      'junction',
    );
    expect(() => acquireWindowsInstallLock(junction)).toThrow('Unsafe installation lock');
    const directory = home();
    mkdirSync(join(directory, 'bin', '.install-lock'));
    expect(() => acquireWindowsInstallLock(directory)).toThrow('legacy installation lock');
    const contents = home();
    writeFileSync(join(contents, 'bin', '.install-lock'), 'x');
    expect(() => acquireWindowsInstallLock(contents)).toThrow('Unsafe installation lock');
  });

  it('repairs an interrupted selector change on every acquisition', () => {
    const made = home();
    const target = generation(made, '0.5.0~aaaaaa');
    symlinkSync(target, join(made, 'bin', 'current.new-crashed'), 'junction');
    const lock = acquireWindowsInstallLock(made);
    try {
      expect(readSelector(made, 'current')).toEqual({
        name: '0.5.0~aaaaaa',
        path: realpathSync.native(target),
      });
      expect(readdirSync(join(made, 'bin')).filter((n) => n.includes('.new-'))).toEqual([]);
    } finally {
      lock.release();
    }
  });

  it('refuses the lock and keeps it free when a selector cannot be repaired', () => {
    const made = home();
    symlinkSync(generation(made, '0.5.0~aaaaaa'), join(made, 'bin', 'current.new-1'), 'junction');
    symlinkSync(generation(made, '0.5.1~bbbbbb'), join(made, 'bin', 'current.new-2'), 'junction');
    expect(() => acquireWindowsInstallLock(made)).toThrow('unfinished changes');
    expect(contender(join(made, 'bin', '.install-lock'))).toBe(0);
  });
});

describe.runIf(windows)('Windows release selectors on NTFS', () => {
  it.each(['symlinkSync', 'rmdirSync', 'renameSync', null] as const)(
    'a change interrupted at %s is repaired by the next lock',
    (step) => {
      const made = home();
      generation(made, '0.5.0~aaaaaa');
      generation(made, '0.5.1~bbbbbb');
      let lock = acquireWindowsInstallLock(made);
      publishSelector(lock, 'current', '0.5.0~aaaaaa');
      let crashed = false;
      const fs: SelectorFs = {
        ...nodeSelectorFs,
        [step ?? 'readdirSync']: (...args: unknown[]) => {
          if (step && !crashed) {
            crashed = true;
            throw new Error(`crash at ${step}`);
          }
          return (nodeSelectorFs as unknown as Record<string, (...a: unknown[]) => unknown>)[
            step ?? 'readdirSync'
          ]!(...args);
        },
      };
      if (step)
        expect(() => publishSelector(lock, 'current', '0.5.1~bbbbbb', { fs })).toThrow('crash');
      else publishSelector(lock, 'current', '0.5.1~bbbbbb', { fs });
      lock.release();
      lock = acquireWindowsInstallLock(made);
      try {
        expect(readSelector(made, 'current').name).toBe(
          step === 'symlinkSync' || step === 'rmdirSync' ? '0.5.0~aaaaaa' : '0.5.1~bbbbbb',
        );
        expect(readdirSync(join(made, 'bin')).filter((n) => n.includes('.new-'))).toEqual([]);
        // Both trees are intact: a selector change never touches a release.
        expect(lstatSync(join(made, 'bin', 'versions', '0.5.0~aaaaaa')).isDirectory()).toBe(true);
      } finally {
        lock.release();
      }
    },
  );

  it('reads a selection published with a differently spelled home', () => {
    // The installer spelled home in lower case (a typed PUDDLE_HOME or
    // --prefix); the daemon reads it as os.homedir() spells it. Node's JS
    // realpath keeps a junction's stored text, so the two used to differ.
    const made = home();
    const lower = made.toLowerCase();
    expect(lower).not.toBe(made);
    generation(made, '0.5.0~aaaaaa');
    const lock = acquireWindowsInstallLock(lower);
    try {
      publishSelector(lock, 'current', '0.5.0~aaaaaa');
    } finally {
      lock.release();
    }
    // A junction written by an older publisher in the caller's spelling reads too.
    symlinkSync(
      join(lower, 'bin', 'versions', '0.5.0~aaaaaa'),
      join(made, 'bin', 'runtime-current'),
      'junction',
    );
    const canonical = realpathSync.native(join(made, 'bin', 'versions', '0.5.0~aaaaaa'));
    for (const spelling of [made, lower, made.toUpperCase()])
      for (const selector of ['current', 'runtime-current'] as const)
        expect(readSelector(spelling, selector)).toEqual({ name: '0.5.0~aaaaaa', path: canonical });
  });

  it('reads a missing selector with no change under way without waiting', () => {
    const made = home();
    const waits: number[] = [];
    expect(() => readSelector(made, 'current', { wait: (ms) => waits.push(ms) })).toThrow(
      'selects no release',
    );
    expect(waits).toEqual([]);
  });

  it('readSelector rides out changes made by another process', async () => {
    const made = home();
    const a = generation(made, '0.5.0~aaaaaa');
    const b = generation(made, '0.5.1~bbbbbb');
    symlinkSync(a, join(made, 'bin', 'current'), 'junction');
    const current = join(made, 'bin', 'current');
    // The installer's two steps, repeated by a hidden child: twelve changes,
    // each followed by a pause longer than the reader's retry window (an
    // installer changes a selector once). Measured here: a reader whose
    // calls meet a change is held until the change ends, so changes closer
    // together than the window keep it in step with the writer.
    const changer = spawn(
      process.execPath,
      [
        '-e',
        `const fs = require('node:fs');
         const [current, a, b] = process.argv.slice(1);
         process.stdout.write('started\\n');
         const pause = new Int32Array(new SharedArrayBuffer(4));
         for (let i = 0; i < 12; i++) {
           const next = current + '.new-' + i;
           fs.symlinkSync(i % 2 ? b : a, next, 'junction');
           fs.rmdirSync(current);
           fs.renameSync(next, current);
           Atomics.wait(pause, 0, 0, 200);
         }`,
        current,
        a,
        b,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true },
    );
    children.push(changer);
    await once(changer.stdout!, 'data');
    const exited = once(changer, 'exit');
    const seen = new Set<string>();
    let running = true;
    void exited.then(() => (running = false));
    while (running) {
      seen.add(readSelector(made, 'current').name);
      await new Promise((resolve) => setImmediate(resolve));
    }
    const [status] = (await exited) as [number | null];
    expect(status).toBe(0);
    expect([...seen].sort()).toEqual(['0.5.0~aaaaaa', '0.5.1~bbbbbb']);
    expect(readSelector(made, 'current').name).toBe('0.5.1~bbbbbb');
    rmdirSync(current);
  });
});
