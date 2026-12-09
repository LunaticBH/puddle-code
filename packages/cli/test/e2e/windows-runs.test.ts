import { describe, expect, it } from 'vitest';
import type { WindowsProcess } from '@puddle/shared/node/platform';
import { builtCliProcesses, recordedFrontends } from '../../e2e/helpers/windows-runs.js';

/**
 * The Windows end-to-end teardown's identity helpers, on a fixed process table: pure, so they
 * run on every OS. They decide which processes a failed run's teardown ends, so each one must
 * name only what the run started.
 */
const cli = 'C:\\work\\puddle\\packages\\cli\\dist\\index.js';
const since = 1_000_000;

function entry(
  pid: number,
  commandLine: string | null,
  createdAtMs: number | null,
): WindowsProcess {
  return { pid, ppid: 1, name: 'node.exe', command: 'node', commandLine, createdAtMs };
}

describe('builtCliProcesses', () => {
  it('finds a detached refresh and the frontend it started, whose parents have exited', () => {
    const table = [
      entry(10, `"C:\\node\\node.exe" ${cli} refresh`, since + 5),
      entry(11, `"C:\\node\\node.exe" "${cli}" launch --no-browser --port 7433`, since + 9),
    ];
    expect(builtCliProcesses(table, cli, since).map((e) => e.pid)).toEqual([10, 11]);
  });

  it('matches the path in any case and with either separator', () => {
    const table = [
      entry(12, `node C:/WORK/Puddle/packages/cli/dist/INDEX.js launch`, since),
      entry(13, `node c:\\work\\puddle\\packages\\cli\\dist\\index.js kill`, since + 1),
    ];
    expect(builtCliProcesses(table, cli, since).map((e) => e.pid)).toEqual([12, 13]);
  });

  it('leaves anything older than the suite, without a creation time, or another program', () => {
    const table = [
      entry(20, `node ${cli} launch`, since - 1),
      entry(21, `node ${cli} launch`, null),
      entry(22, `node C:\\other\\packages\\cli\\dist\\index.js launch`, since + 1),
      entry(23, null, since + 1),
      entry(process.pid, `node ${cli} launch`, since + 1),
    ];
    expect(builtCliProcesses(table, cli, since)).toEqual([]);
  });
});

describe('recordedFrontends', () => {
  it('finds each recorded frontend whose command line names this build, once', () => {
    const table = [
      entry(30, `node ${cli} launch`, since),
      entry(31, `node ${cli} launch`, since + 1),
      entry(32, 'node C:\\elsewhere\\index.js', since + 2),
    ];
    const found = recordedFrontends(
      table,
      [{ pid: 30 }, null, { pid: 31 }, { pid: 30 }, { pid: 32 }],
      cli,
    );
    expect(found.map((e) => e.pid)).toEqual([30, 31]);
  });
});
