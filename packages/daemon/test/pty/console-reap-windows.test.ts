import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  isPidAlive,
  listWindowsProcesses,
  system32Path,
  type WindowsProcess,
} from '@puddle/shared/node/platform';
import { ConptyHelper } from '../../src/pty/conpty-jobs.js';
import { conptyHelperPath } from '../../src/pty/conpty-helper-path.js';
import { reapOwnerConsoles } from '../../src/pty/console-reap.js';
import { ptyRootsFile, readPtyRoots, writePtyRoots } from '../../src/pty/pty-roots.js';
import { guiProgram, marked, stopMarked, survivors, waitUntil } from '../helpers/process-trees.js';

/**
 * The console reap against real processes (stage 2 plan, S2-7): a stand-in
 * runtime owner (test/helpers/console-reap-owner.mjs, the built PtyManager
 * with a roots record) runs `cmd.exe` in a ConPTY, which has started a GUI
 * programme, a Start-Process child and a node child that ignores its
 * console's close. The owner is killed with `taskkill /F`, as a crash would
 * end it. The owner imports `dist/`, so the daemon must be built first
 * (`pnpm typecheck` runs `tsc -b`).
 */

/**
 * Removes `dir` once the processes that had it as their directory have let
 * go of it, a moment after they end (Node's own rm retries do not wait for
 * that here).
 */
async function removeWhenReleased(dir: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

const owner = fileURLToPath(new URL('../helpers/console-reap-owner.mjs', import.meta.url));

describe.skipIf(process.platform !== 'win32')('the console reap on Windows', () => {
  const markers: string[] = [];
  const children: ChildProcess[] = [];
  const helpers: ConptyHelper[] = [];
  afterEach(async () => {
    for (const child of children.splice(0)) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    for (const marker of markers.splice(0)) {
      // An owner still running at the end is dead now: its PTY's processes,
      // which keep the directory open, go as the reap ends them.
      await reapOwnerConsoles(ptyRootsFile(marker), { consoles: helper() }).catch(() => {});
      await stopMarked(marker);
      await removeWhenReleased(marker);
    }
    for (const made of helpers.splice(0)) {
      if (made.pid !== undefined && isPidAlive(made.pid)) process.kill(made.pid);
    }
  });

  const role = (entry: WindowsProcess) =>
    (entry.commandLine ?? '').split(':').pop()!.replace(/"/g, '').trim();

  async function startOwner() {
    // A space and an apostrophe, as a user profile's temporary directory may hold.
    const dir = mkdtempSync(join(tmpdir(), "puddle reap o'wner-"));
    markers.push(dir);
    const child = spawn(process.execPath, [owner, dir, conptyHelperPath(), await guiProgram()], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    children.push(child);
    let errors = '';
    child.stderr!.on(
      'data',
      (chunk: Buffer) => (errors = (errors + chunk.toString()).slice(-4096)),
    );
    const lines = createInterface({ input: child.stdout! });
    await new Promise<void>((resolve, reject) => {
      lines.on('line', (line) => line === 'ready' && resolve());
      child.once('exit', (code) => reject(new Error(`owner exited ${code}: ${errors}`)));
    });
    let tree: WindowsProcess[] = [];
    await waitUntil(
      async () => {
        tree = await marked(dir);
        return ['gui', 'start-process', 'ignoring'].every((name) =>
          tree.some((entry) => role(entry) === name && entry.name.toLowerCase() !== 'cmd.exe'),
        );
      },
      30_000,
      'the owner’s three children',
    );
    const pick = (name: string) =>
      tree.filter(
        (entry) =>
          role(entry) === name &&
          entry.name.toLowerCase() !== 'cmd.exe' &&
          entry.name.toLowerCase() !== 'powershell.exe',
      );
    return {
      dir,
      child,
      rootsFile: ptyRootsFile(dir),
      gui: pick('gui'),
      startProcess: pick('start-process'),
      ignoring: pick('ignoring'),
    };
  }

  function unrelated(dir: string) {
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1e9)', `${dir}:unrelated`], {
      stdio: 'ignore',
      windowsHide: true,
    });
    children.push(child);
    return child;
  }

  function helper() {
    const made = new ConptyHelper();
    helpers.push(made);
    return made;
  }

  it('ends what ignores the console close and the host, sparing what left the console', async () => {
    const started = await startOwner();
    const bystander = unrelated(started.dir);
    const record = readPtyRoots(started.rootsFile)!;
    const host = record.roots[0]!.host!;
    expect(record.owner.pid).toBe(started.child.pid);
    // While the owner runs, the reap touches nothing and keeps the record.
    expect(await reapOwnerConsoles(started.rootsFile, { consoles: helper() })).toEqual({
      outcome: 'running',
      ended: 0,
    });
    expect(existsSync(started.rootsFile)).toBe(true);
    expect(await survivors(started.ignoring, 0)).toHaveLength(1);

    const exited = once(started.child, 'exit');
    await promisify(execFile)(
      system32Path('taskkill.exe'),
      ['/F', '/PID', String(started.child.pid)],
      {
        windowsHide: true,
      },
    );
    await exited;
    const result = await reapOwnerConsoles(started.rootsFile, { consoles: helper() });
    expect(result.outcome).toBe('reaped');
    // The reap itself ended them (at least the recorded host), not only Windows.
    expect(result.ended).toBeGreaterThanOrEqual(1);
    expect(existsSync(started.rootsFile)).toBe(false);
    expect(await survivors(started.ignoring)).toEqual([]);
    const table = await listWindowsProcesses({ fresh: true });
    expect(
      table.some((entry) => entry.pid === host.pid && entry.createdAtMs === host.createdAtMs),
    ).toBe(false);
    // What left the console, and a process that is none of the owner's, run on.
    expect(await survivors(started.startProcess, 0)).toHaveLength(1);
    expect(await survivors(started.gui, 0)).toHaveLength(1);
    expect(bystander.exitCode).toBeNull();
    expect(isPidAlive(bystander.pid!)).toBe(true);
    // Idempotent: the record is gone, so a second reap has nothing to do.
    expect(await reapOwnerConsoles(started.rootsFile, { consoles: helper() })).toEqual({
      outcome: 'none',
      ended: 0,
    });
  }, 90_000);

  it('never takes a reused pid for a recorded owner, host or root', async () => {
    const started = await startOwner();
    const record = readPtyRoots(started.rootsFile)!;
    const root = record.roots[0]!;
    // The owner's pid recorded with another creation time: a process that
    // held it before. That owner is dead, but what runs under the pids it
    // recorded was created at other times than recorded, so nothing is the
    // dead owner's.
    const file = ptyRootsFile(mkdtempSync(join(started.dir, 'reused-')));
    writePtyRoots(file, { pid: record.owner.pid, createdAtMs: record.owner.createdAtMs - 60_000 }, [
      {
        ...root,
        startedAtMs: root.startedAtMs - 60_000,
        spawnedAtMs: root.spawnedAtMs - 60_000,
        ...(root.createdAtMs === undefined ? {} : { createdAtMs: root.createdAtMs - 60_000 }),
        host: { pid: root.host!.pid, createdAtMs: root.host!.createdAtMs - 60_000 },
      },
    ]);
    const result = await reapOwnerConsoles(file, { consoles: helper(), consoleCloseMs: 500 });
    expect(result).toEqual({ outcome: 'reaped', ended: 0 });
    expect(await survivors(started.ignoring, 0)).toHaveLength(1);
    expect(isPidAlive(root.pid)).toBe(true);
    expect(isPidAlive(root.host!.pid)).toBe(true);
    expect(started.child.exitCode).toBeNull();
    // The real record still reads as a running owner's.
    expect((await reapOwnerConsoles(started.rootsFile, { consoles: helper() })).outcome).toBe(
      'running',
    );
  }, 90_000);
});
