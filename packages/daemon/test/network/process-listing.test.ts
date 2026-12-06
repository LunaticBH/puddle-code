import type { WindowsProcess, WindowsProcessListOptions } from '@puddle/shared/node/platform';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseProcessSnapshot } from '../../src/pty/foreground-process.js';
import {
  processesBelow,
  runtimeProcessRoots,
  type ListedProcess,
} from '../../src/ports/process-tree.js';
import { placement } from '../helpers/runtime-placement.js';
import { fixtureLine, setup, terminal } from '../helpers/runtime-fixture.js';

const entry = (
  pid: number,
  ppid: number,
  createdAtMs: number | null,
  commandLine: string | null,
  name = 'node.exe',
): WindowsProcess => ({
  pid,
  ppid,
  name,
  command: name.toLowerCase().replace(/\.exe$/, ''),
  commandLine,
  createdAtMs,
  executablePath: null,
});

describe('processesBelow on an injected Windows table', () => {
  it('lists descendants with their command lines from one fresh read, roots excluded', async () => {
    const reads: WindowsProcessListOptions[] = [];
    const table = [
      entry(100, 4, 1_000, '"C:\\Program Files\\nodejs\\node.exe" -i'),
      entry(101, 100, 1_100, 'C:\\Windows\\System32\\cmd.exe /c build.cmd', 'cmd.exe'),
      entry(102, 101, 1_200, '"C:\\nodejs\\node.exe" C:\\npm\\codex\\bin\\codex.js --yolo'),
      entry(103, 102, 1_300, null, 'conhost.exe'),
      entry(200, 4, 1_000, 'unrelated.exe', 'unrelated.exe'),
    ];
    const listed = await processesBelow([100], {
      platform: 'win32',
      windowsProcesses: async (options) => {
        reads.push(options);
        return table;
      },
    });
    expect(reads).toEqual([{ fresh: true }]);
    expect(listed).toEqual<ListedProcess[]>([
      {
        pid: 101,
        parent: 100,
        command: 'cmd /c build.cmd',
        commandLine: 'C:\\Windows\\System32\\cmd.exe /c build.cmd',
        createdAtMs: 1_100,
      },
      {
        pid: 102,
        parent: 101,
        command: 'node C:/npm/codex/bin/codex.js --yolo',
        commandLine: '"C:\\nodejs\\node.exe" C:\\npm\\codex\\bin\\codex.js --yolo',
        createdAtMs: 1_200,
      },
      { pid: 103, parent: 102, command: 'conhost', commandLine: null, createdAtMs: 1_300 },
    ]);
  });

  it('refuses a reused pid: a child older than its parent, or below a missing root', async () => {
    const table = [
      entry(700, 4, 5_000, 'node.exe -i'),
      // Started before 700 existed: an orphan of an earlier holder of pid 700.
      entry(701, 700, 4_000, 'node.exe orphan.js'),
      entry(702, 700, 5_100, 'node.exe child.js'),
      // 900 is not in the table, so nothing below it can be checked.
      entry(901, 900, 6_000, 'node.exe adopted.js'),
    ];
    const listed = await processesBelow([700, 900], {
      platform: 'win32',
      windowsProcesses: async () => table,
    });
    expect(listed.map((item) => item.pid)).toEqual([702]);
  });

  it('refuses a root whose pid was reused after its identity was recorded', async () => {
    // A sidecar recorded at creation time 2_000 exited; pid 300 now belongs to
    // an unrelated process born at 9_000, whose own children are all younger.
    const table = [
      entry(300, 4, 9_000, 'unrelated.exe --token secret', 'unrelated.exe'),
      entry(301, 300, 9_100, 'unrelated.exe --child --token secret', 'unrelated.exe'),
      entry(400, 4, 1_000, 'node.exe -i'),
      entry(401, 400, 1_100, 'node.exe child.js'),
      entry(500, 4, null, 'withheld.exe', 'withheld.exe'),
      entry(501, 500, 1_200, 'withheld.exe --child', 'withheld.exe'),
    ];
    const read = async () => table;
    const pids = async (roots: Parameters<typeof processesBelow>[0]) =>
      (await processesBelow(roots, { platform: 'win32', windowsProcesses: read })).map(
        (item) => item.pid,
      );
    expect(await pids([{ pid: 300, createdAtMs: 2_000 }])).toEqual([]);
    expect(await pids([{ pid: 300, notAfterMs: 5_000 }])).toEqual([]);
    // The same pid given twice must satisfy every identity given for it.
    expect(await pids([300, { pid: 300, createdAtMs: 2_000 }])).toEqual([]);
    expect(await pids([{ pid: 400, createdAtMs: 1_000, notAfterMs: 5_000 }])).toEqual([401]);
    // A withheld creation time cannot prove identity.
    expect(await pids([{ pid: 500, notAfterMs: 5_000 }])).toEqual([]);
    // Bare pids keep the unchecked walk.
    expect(await pids([300, 500])).toEqual([301, 501]);
  });

  it('ignores root identities on POSIX, where ps gives no creation time', async () => {
    const stdout = [
      '  100     1   100   100 pts/0    Ss   /bin/sh',
      '  101   100   101   101 pts/0    S+   sleep 30',
    ].join('\n');
    const listed = await processesBelow([{ pid: 100, createdAtMs: 1, notAfterMs: 0 }], {
      platform: 'linux',
      posixProcesses: async () => parseProcessSnapshot(stdout),
    });
    expect(listed.map((item) => item.pid)).toEqual([101]);
  });

  it('reads nothing for no roots', async () => {
    let reads = 0;
    const listed = await processesBelow([], {
      platform: 'win32',
      windowsProcesses: async () => {
        reads += 1;
        return [];
      },
    });
    expect(listed).toEqual([]);
    expect(reads).toBe(0);
  });
});

describe('processesBelow on an injected ps snapshot', () => {
  it('walks parsed ps rows with their args, skipping malformed rows and cycles', async () => {
    const stdout = [
      '  100     1   100   100 pts/0    Ss   /bin/sh',
      '  101   100   101   101 pts/0    S+   node /home/u/.npm/codex/bin/codex.js --yolo',
      'garbage line',
      '  102   101   101   101 pts/0    S+   sleep 30',
      '  103   103   103    -1 ?        S    self-parented',
      '  200     1   200    -1 ?        S    unrelated',
    ].join('\n');
    const listed = await processesBelow([100], {
      platform: 'linux',
      posixProcesses: async () => parseProcessSnapshot(stdout),
    });
    expect(listed).toEqual<ListedProcess[]>([
      { pid: 101, parent: 100, command: 'node /home/u/.npm/codex/bin/codex.js --yolo' },
      { pid: 102, parent: 101, command: 'sleep 30' },
    ]);
  });
});

describe('runtimeProcessRoots', () => {
  it('takes terminal PTY roots and sidecars once each, skipping unstarted terminals', () => {
    expect(
      runtimeProcessRoots({
        terminals: [{ pid: 10 }, { pid: null }, { pid: 11 }],
        agent: { sidecar_pids: [12, 10] },
      } as unknown as Parameters<typeof runtimeProcessRoots>[0]),
    ).toEqual([10, 11, 12]);
    expect(
      runtimeProcessRoots({ terminals: [], agent: null } as unknown as Parameters<
        typeof runtimeProcessRoots
      >[0]),
    ).toEqual([]);
  });
});

describe('processesBelow under a real runtime owner', () => {
  const started: number[] = [];
  const pidFiles: string[] = [];
  afterEach(() => {
    // The marker child records its own pid, so it is stopped even when the
    // listing never found it.
    for (const file of pidFiles.splice(0)) {
      try {
        started.push(Number(readFileSync(file, 'utf8')));
      } catch {
        /* The child never started. */
      }
      rmSync(dirname(file), { recursive: true, force: true });
    }
    for (const pid of started.splice(0)) {
      if (!Number.isInteger(pid) || pid <= 0) continue;
      try {
        process.kill(pid);
      } catch {
        /* Already exited. */
      }
    }
  });

  it('lists a child of the main terminal with its command line', async () => {
    const { client } = await setup();
    const term = terminal(client.state);
    const pidFile = join(mkdtempSync(join(tmpdir(), 'puddle-listing-')), 'marker.pid');
    pidFiles.push(pidFile);
    // Double quotes only: the POSIX line wraps the script in single quotes.
    const script = `require("node:fs").writeFileSync(${JSON.stringify(pidFile.replaceAll('\\', '/'))}, String(process.pid)); setTimeout(() => {}, 30000)`;
    await client.request({
      placement: placement(client),
      t: 'input',
      term: 'agent',
      generation: term.generation,
      source: 'human',
      data: fixtureLine(
        `'${process.execPath}' -e '${script}' listing-marker &\n`,
        `require('node:child_process').spawn(${JSON.stringify(process.execPath)}, ['-e', ${JSON.stringify(script)}, 'listing-' + 'marker'], { stdio: 'ignore' })`,
      ),
    });
    const roots = runtimeProcessRoots(client.state!);
    expect(roots).toContain(term.pid);
    let found: ListedProcess | undefined;
    const deadline = Date.now() + 15_000;
    while (!found && Date.now() < deadline) {
      const listed = await processesBelow(roots);
      found = listed.find((item) => item.command.includes('listing-marker'));
      if (!found) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (found) started.push(found.pid);
    expect(found).toBeDefined();
    if (process.platform === 'win32') {
      expect(found!.command.startsWith('node ')).toBe(true);
      expect(found!.commandLine).toContain('listing-marker');
      expect(found!.createdAtMs).toEqual(expect.any(Number));
    } else {
      expect(found!.commandLine).toBeUndefined();
    }
  });
});
