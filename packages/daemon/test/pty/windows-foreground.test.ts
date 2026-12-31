import { tmpdir } from 'node:os';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { WindowsProcess } from '@puddle/shared/node/platform';
import { LogStore } from '../../src/logs/log-store.js';
import {
  foregroundProcesses,
  readProcessSnapshot,
  TerminalProcessReader,
  windowsProcessSnapshot,
} from '../../src/pty/foreground-process.js';
import { PtyManager } from '../../src/pty/pty-manager.js';
import { TerminalAgentMonitor } from '../../src/sessions/terminal-agent-monitor.js';
import { stopPtysAfterFile } from '../helpers/process-guard.js';
import { waitUntil } from '../helpers/process-trees.js';
import { temporaryDirs } from '../../../shared/test/helpers/temporary-dirs.js';

const dirs = temporaryDirs();
afterAll(() => dirs.removeAll());

/**
 * Foreground-agent recognition on Windows (docs/engineering/host/windows-native.md, decision 8): no
 * terminals or job control, so a terminal's processes are its PTY root and
 * every creation-consistent descendant, read from the Win32_Process table
 * rather than `ps`. Injected tables run on any OS; the last block reads the
 * real table under a real ConPTY.
 */

const entry = (
  pid: number,
  ppid: number,
  createdAtMs: number | null,
  name = 'node.exe',
): WindowsProcess => ({
  pid,
  ppid,
  name,
  command: name.replace(/\.exe$/i, '').toLowerCase(),
  commandLine: `${name} ${pid}`,
  createdAtMs,
});

describe('a Windows terminal’s processes', () => {
  const table = [
    entry(0, 0, null, 'System Idle Process'),
    entry(100, 1, 1_000, 'pwsh.exe'),
    entry(101, 100, 1_100),
    entry(102, 101, 1_200),
    entry(103, 100, 900), // older than 100: an earlier holder's orphan
    entry(104, 103, 950),
    entry(200, 1, 1_000), // another terminal's
  ];

  it('is the root and its creation-consistent descendants, from the table, never ps', async () => {
    const tables = vi.fn(async () => table);
    const reader = new TerminalProcessReader({ platform: 'win32', windowsProcesses: tables });
    expect([...(await reader.read(100, 'first')).keys()].sort()).toEqual([100, 101, 102]);
    expect(tables).toHaveBeenCalledTimes(1);
  });

  it('is empty once another process holds the root’s pid in the same generation', async () => {
    let current = table;
    const reader = new TerminalProcessReader({
      platform: 'win32',
      windowsProcesses: async () => current,
    });
    expect((await reader.read(100, 'first')).size).toBe(3);
    current = [entry(100, 1, 5_000, 'cmd.exe'), entry(101, 100, 5_100)];
    expect((await reader.read(100, 'first')).size).toBe(0);
    // A new terminal generation establishes its own root.
    expect([...(await reader.read(100, 'second')).keys()].sort()).toEqual([100, 101]);
  });

  it('keeps refusing a later holder of the root’s pid for the rest of the generation', async () => {
    let current = table;
    const reader = new TerminalProcessReader({
      platform: 'win32',
      windowsProcesses: async () => current,
    });
    expect((await reader.read(100, 'first')).size).toBe(3);
    const impostor = [entry(100, 1, 5_000, 'cmd.exe'), entry(101, 100, 5_100)];
    current = impostor;
    expect((await reader.read(100, 'first')).size).toBe(0);
    expect((await reader.read(100, 'first')).size).toBe(0);
    // A read without the root, or a failed read, does not forget it either.
    current = [];
    expect((await reader.read(100, 'first')).size).toBe(0);
    current = impostor;
    expect((await reader.read(100, 'first')).size).toBe(0);
    let fail = true;
    const failing = new TerminalProcessReader({
      platform: 'win32',
      windowsProcesses: async () => {
        if (fail) throw new Error('table unreadable');
        return current;
      },
    });
    fail = false;
    current = table;
    expect((await failing.read(100, 'first')).size).toBe(3);
    fail = true;
    await expect(failing.read(100, 'first')).rejects.toThrow('table unreadable');
    fail = false;
    current = impostor;
    expect((await failing.read(100, 'first')).size).toBe(0);
  });

  it('is empty without its root, and propagates a failed read rather than an empty success', async () => {
    let fail = false;
    const reader = new TerminalProcessReader({
      platform: 'win32',
      windowsProcesses: async () => {
        if (fail) throw new Error('table unreadable');
        return table;
      },
    });
    expect((await reader.read(300, 'first')).size).toBe(0);
    fail = true;
    await expect(reader.read(100, 'first')).rejects.toThrow('table unreadable');
    reader.dispose();
    expect((await reader.read(100, 'first')).size).toBe(0);
  });

  it('counts every root-to-leaf path as foreground, within the traversal bound', () => {
    const entries = windowsProcessSnapshot(table);
    expect([...foregroundProcesses(100, entries, 'win32')].map((p) => p.map((e) => e.pid))).toEqual(
      [[100, 101, 102]],
    );
    expect([...foregroundProcesses(300, entries, 'win32')]).toEqual([]);
    const deep = [entry(100, 1, 1)];
    for (let index = 0; index < 40_000; index++)
      deep.push(entry(1000 + index, index ? 999 + index : 100, 2 + index));
    expect(() => [...foregroundProcesses(100, windowsProcessSnapshot(deep), 'win32')]).toThrow(
      'ancestry inspection exceeded capacity',
    );
  });

  it('reads one snapshot of the whole table', async () => {
    const entries = await readProcessSnapshot('win32', async () => table);
    expect(entries.get(102)).toMatchObject({
      parent: 101,
      createdAtMs: 1_200,
      command: 'node 102',
    });
  });
});

describe.runIf(process.platform === 'win32')('a Windows terminal’s agent, for real', () => {
  it('recognises a node child of a ConPTY root', async () => {
    const logs = new LogStore(dirs.make('puddle-logs-'), 64 * 1024);
    const ptys = new PtyManager(logs);
    stopPtysAfterFile(ptys);
    const marker = `puddle-fg-agent-${process.pid}`;
    // A shell-like root that runs the agent as its child, on the same console.
    const root =
      "const { spawn } = require('node:child_process');" +
      "spawn(process.execPath, ['-e', 'setInterval(()=>{},1e9)', process.argv[1] + ':agent'], { stdio: 'inherit' });" +
      'setInterval(() => {}, 1e9);';
    ptys.spawn('fg', 'agent', process.execPath, ['-e', root, marker], { cwd: tmpdir() });
    const pid = ptys.pidFor('fg', 'agent')!;
    expect(pid).toBeGreaterThan(0);
    const reader = new TerminalProcessReader();
    const monitor = new TerminalAgentMonitor({
      targets: () => [{ session: 'fg', runtime: 'fg', pid }],
      adapters: [
        {
          id: 'codex',
          matchesProcess: (command) =>
            command.startsWith('node ') && command.includes(`${marker}:agent`),
          statusPatterns: { busy: [], waitingInput: [] },
        },
      ],
      snapshot: () => reader.read(pid, 'first'),
      changed: () => undefined,
      intervalMs: 60_000,
    });
    try {
      await waitUntil(
        async () => {
          await monitor.refresh();
          return monitor.get('fg', 'fg') === 'codex';
        },
        30_000,
        'the agent recognised',
      );
    } finally {
      monitor.dispose();
      reader.dispose();
      ptys.kill('fg', 'agent');
      await ptys.settleTeardowns(10_000);
    }
  });
});
