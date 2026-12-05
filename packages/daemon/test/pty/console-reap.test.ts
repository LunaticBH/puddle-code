import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { WindowsProcess } from '@puddle/shared/node/platform';
import type { ConptyConsole, ConsoleInspector } from '../../src/pty/conpty-jobs.js';
import { reapOwnerConsoles, type ConsoleReapDeps } from '../../src/pty/console-reap.js';
import {
  ptyRootsFile,
  readPtyRoots,
  writePtyRoots,
  type PtyRootRecord,
  type PtyRootsOwner,
} from '../../src/pty/pty-roots.js';

/**
 * What the console reap ends after a Windows runtime owner dies (stage 2
 * plan, S2-7, rebuilt from the fork's daemon reap around one owner's
 * record), against stand-in process tables and a stand-in ConPTY helper, so
 * it runs on every OS (console-reap-windows.test.ts runs it against real
 * processes): what is still attached to one of the owner's consoles, and
 * never a GUI programme, what one started, or a process that left the
 * console (detached, or in a console of its own).
 */

interface Process extends WindowsProcess {
  gui: boolean;
  /** Started by a GUI programme below its PTY's root (as the helper's scan says). */
  guiStarted: boolean;
  /** The console host it names: 0 for none (detached). */
  consoleHost: number;
}

const entry = (
  pid: number,
  ppid: number,
  createdAtMs: number,
  more: Partial<Process> = {},
): Process => ({
  pid,
  ppid,
  name: 'node.exe',
  command: 'node',
  commandLine: `node.exe ${pid}`,
  createdAtMs,
  gui: false,
  guiStarted: false,
  consoleHost: 0,
  ...more,
});
/** A PTY's headless console host. */
const conhost = (pid: number, ppid: number, createdAtMs: number) =>
  entry(pid, ppid, createdAtMs, {
    name: 'conhost.exe',
    command: 'conhost',
    commandLine: '\\\\?\\C:\\WINDOWS\\system32\\conhost.exe --headless --width 120 --height 32',
  });
/** The console host of a console of its own (Start-Process, a hidden child): its owner's child. */
const ownConsole = (pid: number, owner: number, createdAtMs: number) =>
  entry(pid, owner, createdAtMs, {
    name: 'conhost.exe',
    command: 'conhost',
    commandLine: '\\??\\C:\\WINDOWS\\system32\\conhost.exe 0xffffffff -ForceV1',
  });

/** A table and a helper over the same processes, recording what it ends, and what exits by itself. */
function world(initial: Process[]) {
  let processes = [...initial];
  const terminated: number[] = [];
  const events: string[] = [];
  let tables = 0;
  const end = (pid: number) => {
    terminated.push(pid);
    events.push(`ended ${pid}`);
    processes = processes.filter((p) => p.pid !== pid);
  };
  const find = (pid: number, createdAtMs: number) =>
    processes.find((p) => p.pid === pid && p.createdAtMs === createdAtMs);
  const key = (p: Process) => `${p.pid}@${p.createdAtMs}`;
  const spared = (p: Process) => p.gui || p.guiStarted;
  const hold = (
    members: () => Process[],
    host: Process | null,
    root: Process | null = null,
  ): ConptyConsole => ({
    rootCreatedAtMs: root?.createdAtMs ?? null,
    host: host ? { pid: host.pid, createdAtMs: host.createdAtMs! } : null,
    alive: async () => ({
      root: root !== null && processes.includes(root),
      host: host !== null && processes.includes(host),
    }),
    scan: async () => ({
      rootAlive: root !== null && processes.includes(root),
      hostAlive: host !== null && processes.includes(host),
      members: members().map((p) => ({
        pid: p.pid,
        createdAtMs: p.createdAtMs!,
        key: key(p),
        gui: p.gui,
        guiStarted: p.guiStarted,
        consoleHost: p.consoleHost,
        listed: false,
      })),
    }),
    terminate: async (keys) => {
      let count = 0;
      for (const each of keys) {
        const target =
          each === 'host'
            ? host
            : each === 'root'
              ? root
              : (members().find((p) => key(p) === each && !spared(p)) ?? null);
        if (target && processes.includes(target)) {
          end(target.pid);
          count++;
        }
      }
      return count;
    },
    release: () => {},
  });
  const inspector: ConsoleInspector = {
    ready: async () => true,
    adopt: async ({ pid, createdAtMs, parentPid, root }) => {
      const host = find(pid, createdAtMs);
      if (!host || host.ppid !== parentPid || host.name !== 'conhost.exe') return 'gone';
      const held = root ? find(root.pid, root.createdAtMs) : undefined;
      // As the helper's scan: what names the host and was created after it.
      return hold(
        () => processes.filter((p) => p.consoleHost === pid && p.createdAtMs! >= createdAtMs),
        host,
        held && held.ppid === parentPid ? held : null,
      );
    },
    classify: async (list) => {
      const held = list.flatMap(({ pid, createdAtMs }) => find(pid, createdAtMs) ?? []);
      return {
        console: hold(() => held.filter((p) => processes.includes(p)), null),
        processes: held.map((p) => ({
          pid: p.pid,
          createdAtMs: p.createdAtMs!,
          key: key(p),
          gui: p.gui,
          consoleHost: p.consoleHost,
        })),
      };
    },
  };
  return {
    terminated,
    events,
    inspector,
    tables: () => tables,
    processes: async () => {
      tables++;
      return processes.map(({ gui: _gui, guiStarted: _started, consoleHost: _host, ...p }) => p);
    },
    /** `pid` exits by itself `afterMs` from now (as a root handling its console's close). */
    exitsAfter: (pid: number, afterMs: number) =>
      setTimeout(() => {
        if (!processes.some((p) => p.pid === pid)) return;
        events.push(`exited ${pid}`);
        processes = processes.filter((p) => p.pid !== pid);
      }, afterMs),
  };
}

const directories: string[] = [];
afterEach(() => {
  for (const made of directories.splice(0)) rmSync(made, { recursive: true, force: true });
});

// The owner (pid 100) ran from 1000; its PTY root 10 was spawned at 2000,
// in the console host 30. Its death is confirmed at 5000.
const owner: PtyRootsOwner = { pid: 100, createdAtMs: 1000 };

function record(roots: PtyRootRecord[], named = owner) {
  const made = mkdtempSync(join(tmpdir(), 'puddle-reap-'));
  directories.push(made);
  const rootsFile = ptyRootsFile(made);
  writePtyRoots(rootsFile, named, roots);
  return rootsFile;
}

const reap = (
  rootsFile: string,
  w: ReturnType<typeof world>,
  more: Partial<ConsoleReapDeps> = {},
) =>
  reapOwnerConsoles(rootsFile, {
    processes: w.processes,
    consoles: w.inspector,
    now: () => 5000,
    ...more,
  });

describe('reapOwnerConsoles', () => {
  const root: PtyRootRecord = {
    pid: 10,
    startedAtMs: 2000,
    spawnedAtMs: 2010,
    host: { pid: 30, createdAtMs: 2005 },
  };
  const { host: _host, ...untold } = root;

  it('ends what is still attached to a recorded console, never a GUI programme, then its host', async () => {
    const rootsFile = record([root]);
    const w = world([
      conhost(30, 100, 2005),
      entry(11, 10, 2100, { consoleHost: 30 }), // still attached, in its CTRL_CLOSE handler
      entry(12, 10, 2200, { consoleHost: 30, gui: true }), // a GUI programme attached to it
      entry(16, 12, 2250, { consoleHost: 30, guiStarted: true }), // and what it started there
      entry(13, 10, 2300, { consoleHost: 50 }), // left the console: a console of its own
      ownConsole(50, 13, 2301),
      entry(14, 10, 2400), // detached
      // Left naming pid 30 when the host it ran in then (an earlier
      // process) was terminated: it was created before this host.
      entry(15, 7, 1500, { consoleHost: 30 }),
    ]);
    expect(await reap(rootsFile, w)).toEqual({ outcome: 'reaped', ended: 2 });
    expect(w.terminated).toEqual([11, 30]);
    expect(existsSync(rootsFile)).toBe(false);
    // Idempotent: the record is gone, and nothing more is read or ended.
    const tables = w.tables();
    expect(await reap(rootsFile, w)).toEqual({ outcome: 'none', ended: 0 });
    expect(w.tables()).toBe(tables);
    expect(w.terminated).toEqual([11, 30]);
  });

  it('touches nothing while the recorded owner runs, or may run, and keeps the record', async () => {
    const attached = () => [conhost(30, 100, 2005), entry(11, 10, 2100, { consoleHost: 30 })];
    for (const holder of [
      entry(100, 1, 1000), // the owner, as recorded
      entry(100, 1, 1001), // within the table's millisecond of it
      { ...entry(100, 1, 0), createdAtMs: null }, // a holder the table cannot date
    ]) {
      const rootsFile = record([root]);
      const w = world([holder, ...attached()]);
      expect(await reap(rootsFile, w)).toEqual({ outcome: 'running', ended: 0 });
      expect(w.terminated).toEqual([]);
      expect(readPtyRoots(rootsFile)).not.toBeNull();
    }
  });

  it('acts once the owner’s pid is held by a later process, never ending that process', async () => {
    const rootsFile = record([root]);
    const w = world([
      entry(100, 1, 9000), // the pid reused after the owner died
      conhost(30, 100, 2005),
      entry(11, 10, 2100, { consoleHost: 30 }),
    ]);
    expect(await reap(rootsFile, w)).toEqual({ outcome: 'reaped', ended: 2 });
    expect(w.terminated).toEqual([11, 30]);
  });

  it('for a console whose host has gone, or is another process now, ends below its root what names that host', async () => {
    for (const host of [[], [conhost(30, 100, 9000)], [conhost(30, 7, 2005)]]) {
      const w = world([
        ...host,
        entry(11, 10, 2100, { consoleHost: 51 }), // a console of its own
        ownConsole(51, 11, 2101),
        entry(12, 10, 2200), // detached
        // Attached to the PTY's console, whose host has gone.
        entry(13, 10, 2300, { consoleHost: 30 }),
        // A Start-Process (or hidden) child whose own console's host was
        // terminated: it names another host, so it left the PTY's console.
        entry(14, 10, 2400, { consoleHost: 77 }),
        entry(15, 14, 2500, { consoleHost: 77 }), // and its child, in that console
      ]);
      await reap(record([root]), w);
      expect(w.terminated).toEqual([13]);
    }
  });

  it('spares what may be attached to a later holder of a recorded host’s pid', async () => {
    const w = world([
      // The PTY's host (30, created at 2005) has gone; another console's host took pid 30 at 2600.
      ownConsole(30, 7, 2600),
      entry(13, 10, 2300, { consoleHost: 30 }), // created before that: the PTY's console's
      entry(16, 10, 2700, { consoleHost: 30 }), // created after: it may be that console's
      entry(17, 10, 2003, { consoleHost: 30 }), // older than the PTY's host: not its
    ]);
    await reap(record([root]), w);
    expect(w.terminated).toEqual([13]);
  });

  it('for a console never told apart, ends below its root only what is attached to a PTY console', async () => {
    const w = world([
      conhost(30, 100, 2005), // the root's console's host, never told apart
      entry(11, 10, 2100, { consoleHost: 50 }), // a hidden child: a console of its own
      ownConsole(50, 11, 2101),
      entry(12, 11, 2200, { consoleHost: 50 }), // and its child, in that console
      entry(13, 10, 2300, { gui: true }), // a GUI programme
      entry(14, 13, 2400, { consoleHost: 30 }), // and what it started, though in the PTY's console
      entry(15, 10, 2500), // detached
      entry(16, 15, 2600, { consoleHost: 52 }), // and what it started
      ownConsole(52, 16, 2601),
      entry(17, 10, 2700, { consoleHost: 30 }), // attached to the PTY's console
      entry(19, 17, 2800, { consoleHost: 30 }), // and its child
      entry(20, 10, 2900, { consoleHost: 77 }), // in a console that has gone
      entry(21, 10, 3000, { consoleHost: 53 }), // naming a host created after it (its pid reused)
      ownConsole(53, 7, 3500),
      entry(18, 17, 6000, { consoleHost: 30 }), // started after the owner's death was confirmed
    ]);
    const result = await reap(record([{ ...untold, exitedAtMs: 4000 }]), w);
    expect(w.terminated.sort((a, b) => a - b)).toEqual([17, 19, 20, 21]);
    expect(result).toEqual({ outcome: 'reaped', ended: 4 });
  });

  it('never ends a Start-Process server below a PowerShell root whose host was never recorded', async () => {
    const w = world([entry(40, 10, 2500, { consoleHost: 41 }), ownConsole(41, 40, 2501)]);
    await reap(record([{ ...untold, exitedAtMs: 4500 }]), w);
    expect(w.terminated).toEqual([]);
  });

  it('leaves the children of a later holder of a dead root’s pid alone', async () => {
    const w = world([
      conhost(30, 100, 2005),
      entry(11, 10, 2100, { consoleHost: 30 }), // the root's
      // The root exited at 3000; a process that took pid 10 then started this.
      entry(18, 10, 3500, { consoleHost: 30 }),
    ]);
    await reap(record([{ ...untold, exitedAtMs: 3000 }]), w);
    expect(w.terminated).toEqual([11]);
  });

  it('ends nothing the owner’s other children started', async () => {
    const w = world([
      conhost(30, 100, 2005),
      entry(10, 100, 2008, { consoleHost: 30 }), // the PTY root, ended through its console
      // A process the owner started (its helper, say), its console, and
      // what it started: no PTY console's.
      entry(20, 100, 3000, { consoleHost: 54 }),
      ownConsole(54, 20, 3001),
      entry(22, 20, 3200, { consoleHost: 54 }),
      entry(23, 20, 3300), // detached
    ]);
    await reap(record([root]), w);
    expect(w.terminated).toEqual([10, 30]);
  });

  /** A recorded PTY whose root still handles its console's close. */
  const closing = () =>
    world([
      conhost(30, 100, 2005),
      entry(10, 100, 2008, { consoleHost: 30 }), // the PTY root
      entry(11, 10, 2100, { consoleHost: 30 }), // and its console child
    ]);
  const recorded = { ...root, createdAtMs: 2008 };

  it('lets a recorded root handle its console’s close, ending what else is attached at once', async () => {
    const w = closing();
    w.exitsAfter(10, 300);
    const confirmed = Date.now();
    const result = await reap(record([recorded]), w, { now: () => confirmed });
    // The root ended its CLI's console meanwhile, then exited; the host goes last.
    expect(w.events).toEqual(['ended 11', 'exited 10', 'ended 30']);
    expect(result.ended).toBe(2);
    expect(Date.now() - confirmed).toBeLessThan(4000);
  });

  it('ends a recorded root once Windows would have ended it', async () => {
    const w = closing();
    // The death is dated 4.7 s before now, so 300 ms of the 5 s close remain.
    const confirmed = Date.now() - 4700;
    const result = await reap(record([recorded]), w, { now: () => confirmed });
    expect(result).toEqual({ outcome: 'reaped', ended: 3 });
    expect(w.events).toEqual(['ended 11', 'ended 10', 'ended 30']);
  });

  it('spares no root it cannot hold as the one recorded', async () => {
    // Recorded as exited (its pid may be another process's now), or created at another time.
    for (const roots of [
      { ...recorded, exitedAtMs: 4000 },
      { ...recorded, createdAtMs: 2009 },
    ]) {
      const w = closing();
      await reap(record([roots]), w, { now: () => Date.now(), consoleCloseMs: 60_000 });
      expect(w.events).toEqual(['ended 10', 'ended 11', 'ended 30']);
    }
  });

  it('below a root whose host is not known, ends the root last, once it exits or Windows would end it', async () => {
    for (const exits of [true, false]) {
      const w = closing();
      if (exits) w.exitsAfter(10, 300);
      // A close bound already past ends a root that does not exit at once.
      const confirmed = exits ? Date.now() : Date.now() - 5000;
      await reap(record([untold]), w, { now: () => confirmed });
      expect(w.events).toEqual(exits ? ['ended 11', 'exited 10'] : ['ended 11', 'ended 10']);
    }
  });

  it('ends nothing and keeps the record without a helper to tell a console programme from a GUI one', async () => {
    const rootsFile = record([root]);
    const w = world([conhost(30, 100, 2005), entry(11, 10, 2100, { consoleHost: 30 })]);
    const unavailable: ConsoleInspector = { ...w.inspector, ready: async () => false };
    for (const consoles of [null, unavailable]) {
      expect(await reap(rootsFile, w, { consoles })).toEqual({ outcome: 'unavailable', ended: 0 });
    }
    expect(w.terminated).toEqual([]);
    expect(readPtyRoots(rootsFile)).not.toBeNull();
  });

  it('keeps the record when the helper stops answering part way', async () => {
    const attached = () => [conhost(30, 100, 2005), entry(11, 10, 2100, { consoleHost: 30 })];
    // No answer to the adoption of a recorded host, or to the classification
    // below a root whose host was never told apart: never taken for "gone".
    const silent = (w: ReturnType<typeof world>): ConsoleInspector[] => [
      { ...w.inspector, adopt: async () => null },
      { ...w.inspector, classify: async () => null },
    ];
    for (const which of [0, 1]) {
      const w = world(attached());
      const rootsFile = record([which === 0 ? root : untold]);
      const result = await reap(rootsFile, w, { consoles: silent(w)[which] });
      expect(result.outcome).toBe('incomplete');
      expect(readPtyRoots(rootsFile)).not.toBeNull();
      // Another reap, answered, ends what is left and removes the record.
      expect((await reap(rootsFile, w)).outcome).toBe('reaped');
      expect(w.terminated).toContain(11);
      expect(existsSync(rootsFile)).toBe(false);
    }
  });

  it('keeps the record when the helper lets go of an adopted console before the end', async () => {
    const w = world([conhost(30, 100, 2005), entry(11, 10, 2100, { consoleHost: 30 })]);
    const rootsFile = record([root]);
    const lost: ConsoleInspector = {
      ...w.inspector,
      adopt: async (host) => {
        const held = await w.inspector.adopt(host);
        return held === null || held === 'gone' ? held : { ...held, alive: async () => null };
      },
    };
    expect((await reap(rootsFile, w, { consoles: lost })).outcome).toBe('incomplete');
    expect(readPtyRoots(rootsFile)).not.toBeNull();
  });

  it('drops a record from an earlier boot without ending anything', async () => {
    const attached = () => [conhost(30, 100, 2005), entry(11, 10, 2100, { consoleHost: 30 })];
    const w = world(attached());
    const rootsFile = record([root]);
    const result = await reap(rootsFile, w, {
      ownerBoot: 'boot-a',
      currentBoot: async () => 'boot-b',
    });
    expect(result).toEqual({ outcome: 'reaped', ended: 0 });
    expect(w.terminated).toEqual([]);
    expect(w.tables()).toBe(0);
    expect(existsSync(rootsFile)).toBe(false);
    // The same boot, or one that cannot be read, is reaped as before.
    for (const current of ['boot-a', null]) {
      const again = world(attached());
      const file = record([root]);
      expect(
        await reap(file, again, { ownerBoot: 'boot-a', currentBoot: async () => current }),
      ).toEqual({ outcome: 'reaped', ended: 2 });
    }
  });

  it('needs no helper for a dead owner that recorded no PTY', async () => {
    const w = world([]);
    const rootsFile = record([]);
    expect(await reap(rootsFile, w, { consoles: null })).toEqual({ outcome: 'reaped', ended: 0 });
    expect(existsSync(rootsFile)).toBe(false);
  });

  it('does nothing without a record, or with a malformed one', async () => {
    const w = world([conhost(30, 100, 2005), entry(11, 10, 2100, { consoleHost: 30 })]);
    const made = mkdtempSync(join(tmpdir(), 'puddle-reap-'));
    directories.push(made);
    expect(await reap(ptyRootsFile(made), w)).toEqual({ outcome: 'none', ended: 0 });
    expect(w.tables()).toBe(0);
    expect(w.terminated).toEqual([]);
  });

  it('stops nothing for an owner that recorded no PTY', async () => {
    const w = world([entry(13, 100, 3000, { consoleHost: 30 }), conhost(30, 100, 2005)]);
    expect(await reap(record([]), w)).toEqual({ outcome: 'reaped', ended: 0 });
    expect(w.terminated).toEqual([]);
  });
});
