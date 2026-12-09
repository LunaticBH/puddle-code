import { describe, expect, it, vi } from 'vitest';
import {
  ConptyHelper,
  sharedConptyJobs,
  type ConsoleMember,
  type ConsoleReader,
  type ConsoleScan,
  type HeldConsole,
} from '../../../src/pty/conpty-jobs.js';
import {
  readTerminalConsoles,
  terminalConsoleHelper,
} from '../../../src/sessions/migration/windows-consoles.js';

/**
 * Each live terminal's console members, read through the daemon's own ConPTY
 * helper for the migration preflight on Windows (SPEC §5).
 */

const HOST = { pid: 7000, createdAtMs: 4_000 };

function member(
  pid: number,
  createdAtMs: number,
  more: Partial<ConsoleMember> = {},
): ConsoleMember {
  return {
    pid,
    createdAtMs,
    key: `${pid}@${createdAtMs}`,
    gui: false,
    guiStarted: false,
    consoleHost: HOST.pid,
    listed: true,
    ...more,
  };
}

function held(members: ConsoleMember[], rootCreatedAtMs = 5_000) {
  const release = vi.fn();
  const scan = vi.fn(
    async () => ({ rootAlive: true, hostAlive: true, members }) as ConsoleScan | null,
  );
  const console: HeldConsole = { rootCreatedAtMs, host: HOST, members: scan, release };
  return { console, scan, release };
}

function reader(answers: Record<number, Awaited<ReturnType<ConsoleReader['consoleOf']>>>) {
  const consoleOf = vi.fn(async (pid: number) => answers[pid] ?? null);
  return { reader: { consoleOf } satisfies ConsoleReader, consoleOf };
}

describe('terminal console members on Windows', () => {
  it('lists what a stop ends: attached console programmes, never the root, a GUI programme or another console’s process', async () => {
    const agent = held([
      // The root itself.
      member(4100, 5_000),
      // An orphan whose launcher exited, still on the console.
      member(4170, 6_000),
      // Named by its console host only (the list was not read).
      member(4171, 6_100, { listed: false }),
      // A GUI programme attached to it, and what one started: a stop spares both.
      member(4172, 6_200, { gui: true }),
      member(4173, 6_300, { guiStarted: true }),
      // Another console's process, and one older than the host.
      member(4174, 6_400, { listed: false, consoleHost: 8000 }),
      member(4175, 3_000, { listed: false }),
    ]);
    const shell = held([member(4200, 5_500), member(4201, 7_000)], 5_500);
    const { reader: helper, consoleOf } = reader({ 4100: agent.console, 4200: shell.console });
    const consoles = await readTerminalConsoles(helper, [4100, 4200], 9_000);
    expect(consoleOf.mock.calls).toEqual([
      [4100, 9_000],
      [4200, 9_000],
    ]);
    expect(agent.scan).toHaveBeenCalledOnce();
    expect(consoles).toEqual(
      new Map([
        [
          4100,
          [
            { pid: 4170, createdAtMs: 6_000 },
            { pid: 4171, createdAtMs: 6_100 },
          ],
        ],
        [4200, [{ pid: 4201, createdAtMs: 7_000 }]],
      ]),
    );
    // Every hold is let go once read.
    expect(agent.release).toHaveBeenCalledOnce();
    expect(shell.release).toHaveBeenCalledOnce();
  });

  it('says a root has gone when it exited or its pid names a later process', async () => {
    const agent = held([member(4100, 5_000)]);
    for (const answer of ['gone', 'other'] as const) {
      const { reader: helper } = reader({ 4100: agent.console, 4200: answer });
      expect(await readTerminalConsoles(helper, [4100, 4200], 9_000)).toBe('root_gone');
    }
    // A root that exited between the hold and the read.
    const exited = held([]);
    exited.scan.mockResolvedValueOnce({ rootAlive: false, hostAlive: true, members: [] });
    expect(await readTerminalConsoles(reader({ 4100: exited.console }).reader, [4100], 9_000)).toBe(
      'root_gone',
    );
    expect(agent.release).toHaveBeenCalledTimes(2);
    expect(exited.release).toHaveBeenCalledOnce();
  });

  it('answers nothing, for the fallback, when the helper cannot tell a console', async () => {
    // No helper, no answer, or a root in no headless console host of its parent's.
    for (const answer of [null, 'none'] as const) {
      const agent = held([member(4100, 5_000)]);
      const { reader: helper } = reader({ 4100: agent.console, 4200: answer });
      expect(await readTerminalConsoles(helper, [4100, 4200], 9_000)).toBeNull();
      expect(agent.release).toHaveBeenCalledOnce();
    }
    // A scan that went unanswered.
    const silent = held([]);
    silent.scan.mockResolvedValueOnce(null);
    expect(await readTerminalConsoles(reader({ 4100: silent.console }).reader, [4100], 9_000)).toBe(
      null,
    );
    expect(silent.release).toHaveBeenCalledOnce();
    // A helper that throws is no answer either.
    const broken: ConsoleReader = {
      consoleOf: () => Promise.reject(new Error('helper broke')),
    };
    expect(await readTerminalConsoles(broken, [4100], 9_000)).toBeNull();
  });

  it('reads through a helper of its own, never the one that holds the daemon’s PTYs', () => {
    // A console that closes while it is attached ends that helper, and an
    // owner's stop may end it: only a read is lost then, never a PTY's hold.
    const reader = terminalConsoleHelper();
    expect(reader).toBeInstanceOf(ConptyHelper);
    expect(reader).not.toBe(sharedConptyJobs());
    expect(terminalConsoleHelper()).toBe(reader);
    // Nothing is started until the first read.
    expect(reader.pid).toBeUndefined();
  });

  it('asks nothing for no roots', async () => {
    const { reader: helper, consoleOf } = reader({});
    expect(await readTerminalConsoles(helper, [], 9_000)).toEqual(new Map());
    expect(consoleOf).not.toHaveBeenCalled();
  });
});
