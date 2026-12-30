import { spawn, type ChildProcess } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';
import { listWindowsProcesses, type WindowsProcess } from '@puddle/shared/node/platform';
import {
  parseFastProcessTable,
  readSharedFastProcesses,
} from '../../../src/sessions/migration/fast-processes.js';
import { terminalConsoleHelper } from '../../../src/sessions/migration/windows-consoles.js';
import { windowsProcessRows } from '../../../src/sessions/migration/windows-processes.js';

/**
 * The fast process table against the WMI query it replaces for the move
 * dialog's check, on the live table of this machine. Windows only: the fast
 * table is read by the daemon's ConPTY helper, which exists only there, and
 * the WMI query has no counterpart elsewhere.
 */

/** The longest command line Windows takes: 32,767 characters with its terminating null. */
const LONGEST = 32_766;
const IDLE = 'setTimeout(()=>{},6e4)';
const UNICODE = ['café', '漢字', 'naïve🙂', 'Ωmega'];

const children: ChildProcess[] = [];
afterAll(() => {
  // Each ends by itself within a minute: this only ends it sooner, by the handle held.
  for (const child of children) if (child.exitCode === null) child.kill();
});

function idleChild(args: readonly string[]): ChildProcess {
  const child = spawn(process.execPath, ['-e', IDLE, ...args], {
    stdio: 'ignore',
    windowsHide: true,
  });
  children.push(child);
  return child;
}

/** How libuv writes an argument into the command line: quoted only when it must be. */
const quoted = (arg: string) => (/[\s"]/.test(arg) || arg === '' ? `"${arg}"` : arg);

/** A whole fast table with every row read, trying a few times past rows that exited meanwhile. */
async function wholeFastTable(): Promise<{ processes: readonly WindowsProcess[]; tries: number }> {
  for (let tries = 1; tries <= 5; tries++) {
    const table = await readSharedFastProcesses();
    expect(table, 'the helper answered with a whole table').not.toBeNull();
    if (table!.unread === 0) return { processes: table!.processes, tries };
  }
  throw new Error('five fast tables in a row had a row the helper could not read');
}

describe.skipIf(process.platform !== 'win32')('the fast process table on Windows', () => {
  it('reports what the WMI query reports for every process alive through both reads', async () => {
    const fixed = `${quoted(process.execPath)} -e ${IDLE} `;
    const long = idleChild(['x'.repeat(LONGEST - fixed.length)]);
    const unicode = idleChild(UNICODE);
    await new Promise((resolve) => setTimeout(resolve, 500));

    const before = await wholeFastTable();
    const wmi = await listWindowsProcesses({ fresh: true });
    const after = await wholeFastTable();

    const key = (row: WindowsProcess) => `${row.pid}@${row.createdAtMs}`;
    const inAfter = new Set(after.processes.map(key));
    const wmiByKey = new Map(wmi.map((row) => [key(row), row]));
    // Alive through both fast reads, so through the WMI read between them.
    const throughout = before.processes.filter((row) => inAfter.has(key(row)));
    expect(throughout.length).toBeGreaterThan(50);
    const compared: string[] = [];
    for (const row of throughout) {
      const other = wmiByKey.get(key(row));
      expect(other, `pid ${row.pid} (${row.name}) is in the WMI table too`).toBeDefined();
      expect(row, `pid ${row.pid} (${row.name})`).toEqual(other);
      compared.push(key(row));
    }
    // Every process WMI saw that both fast reads saw is the same row, and
    // the other way round: nothing either source can read is dropped.
    const inBefore = new Set(before.processes.map(key));
    for (const row of wmi) {
      if (inBefore.has(key(row)) && inAfter.has(key(row))) expect(compared).toContain(key(row));
    }

    // What the check matches and fingerprints is the same text from both.
    const fastRows = windowsProcessRows(before.processes, Date.now());
    const wmiRows = windowsProcessRows(wmi, Date.now());
    for (const row of throughout) {
      if (!fastRows.has(row.pid)) continue;
      expect(fastRows.get(row.pid)!.command).toBe(wmiRows.get(row.pid)!.command);
      expect(fastRows.get(row.pid)!.display).toBe(wmiRows.get(row.pid)!.display);
    }

    // The longest command line Windows takes, and text beyond ASCII.
    const longRow = before.processes.find((row) => row.pid === long.pid)!;
    expect(longRow.commandLine).toHaveLength(LONGEST);
    expect(wmi.find((row) => row.pid === long.pid)?.commandLine).toBe(longRow.commandLine);
    const unicodeRow = before.processes.find((row) => row.pid === unicode.pid)!;
    expect(unicodeRow.commandLine).toBe(`${fixed}${UNICODE.join(' ')}`);
    expect(wmi.find((row) => row.pid === unicode.pid)?.commandLine).toBe(unicodeRow.commandLine);
    // The test's own row, read in full, and its parent link.
    const self = before.processes.find((row) => row.pid === process.pid)!;
    expect(self.commandLine).not.toBeNull();
    expect(before.processes.find((row) => row.pid === long.pid)?.ppid).toBe(process.pid);

    // Processes Windows will not open for this user (the System process, a
    // protected or elevated one) are kept, with no command line, as WMI keeps them.
    const system = before.processes.find((row) => row.pid === 4);
    expect(system).toMatchObject({ name: 'System', commandLine: null, executablePath: null });
    const withheld = throughout.filter((row) => row.commandLine === null);
    expect(withheld.length).toBeGreaterThan(1);
    // The idle process has no image name: it takes WMI's name for it.
    expect(before.processes.find((row) => row.pid === 0)).toMatchObject({
      name: 'System Idle Process',
      ppid: 0,
      commandLine: null,
    });
    console.log(
      `compared ${compared.length} processes (${withheld.length} withheld); ` +
        `fast tables needed ${before.tries} and ${after.tries} reads`,
    );
  }, 60_000);

  it('marks a row it could not read, and keeps every other, while processes start and exit', async () => {
    const steady = idleChild([]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    let unreadRows = 0;
    let tables = 0;
    const churn: Promise<void>[] = [];
    for (let round = 0; round < 10; round++) {
      // Short-lived processes exiting while the helper reads.
      for (let i = 0; i < 4; i++)
        churn.push(
          new Promise((resolve) => {
            const child = spawn(process.execPath, ['-e', '0'], {
              stdio: 'ignore',
              windowsHide: true,
            });
            child.on('exit', () => resolve());
            child.on('error', () => resolve());
          }),
        );
      const json = await terminalConsoleHelper().processTable();
      const table = parseFastProcessTable(json!, process.pid);
      expect(table, 'a whole table, unread rows marked').not.toBeNull();
      tables++;
      unreadRows += table!.unread;
      expect(table!.processes.some((row) => row.pid === steady.pid)).toBe(true);
      // An unread row carries neither a command line nor a path.
      for (const row of JSON.parse(json!) as Array<{ u?: number; c: unknown; e: unknown }>)
        if (row.u === 1) expect([row.c, row.e]).toEqual([null, null]);
    }
    await Promise.all(churn);
    console.log(`${tables} tables during churn, ${unreadRows} rows marked unread`);
  }, 60_000);
});
