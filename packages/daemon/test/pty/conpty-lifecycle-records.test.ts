import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pty from 'node-pty';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConptyLifecycle } from '../../src/pty/conpty-lifecycle.js';
import type { ConptyConsole, ConptyJobs, ConsoleScan } from '../../src/pty/conpty-jobs.js';
import { ptyRootsFile, readPtyRoots } from '../../src/pty/pty-roots.js';

/**
 * How a runtime owner's ConPTY lifecycle keeps its roots record (stage 2
 * plan, S2-4), with a stand-in helper and node-pty process: nothing is
 * spawned, so this runs on every OS.
 */
describe('the ConPTY lifecycle’s roots record', () => {
  const directories: string[] = [];
  const rootsFile = () => {
    const made = mkdtempSync(join(tmpdir(), 'puddle-conpty-records-'));
    directories.push(made);
    return ptyRootsFile(made);
  };
  afterEach(() => {
    vi.restoreAllMocks();
    for (const made of directories.splice(0)) rmSync(made, { recursive: true, force: true });
  });

  /** A helper whose readiness and `created` answer the test sets. */
  function helper(console: ConptyConsole | null = null) {
    const state = { ready: false, created: null as number | null, asked: 0 };
    const jobs: ConptyJobs = {
      ready: () => Promise.resolve(state.ready),
      created: () => {
        state.asked++;
        return Promise.resolve(state.created);
      },
      track: () => Promise.resolve(console),
    };
    return { state, jobs };
  }

  it('names itself once the helper recovers from a failed start, and records its consoles', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const file = rootsFile();
    const { state, jobs } = helper();
    const lifecycle = new ConptyLifecycle({ rootsFile: file, jobs });
    await expect(lifecycle.prepare()).rejects.toThrow('could not name this process');
    expect(readPtyRoots(file)).toBeNull();
    // The helper starts on its retry; its first `created` answer is lost.
    state.ready = true;
    await expect(lifecycle.prepare()).rejects.toThrow('could not name this process');
    state.created = 1234;
    await lifecycle.prepare();
    expect(readPtyRoots(file)).toEqual({
      owner: { pid: process.pid, createdAtMs: 1234 },
      roots: [],
    });
    // Named once: later PTYs do not ask again.
    const asked = state.asked;
    await lifecycle.prepare();
    expect(state.asked).toBe(asked);
  });

  it('keeps a PTY in the record until its teardown ends, not just until its exit is reported', async () => {
    const file = rootsFile();
    let finishScan: (scan: ConsoleScan | null) => void = () => {};
    const released = vi.fn();
    const held: ConptyConsole = {
      rootCreatedAtMs: 5000,
      host: { pid: 77, createdAtMs: 4999 },
      alive: () => Promise.resolve({ root: false, host: false }),
      // The teardown's scan of what is attached is slow to come back.
      scan: () => new Promise((resolve) => (finishScan = resolve)),
      terminate: () => Promise.resolve(0),
      release: released,
    };
    const { state, jobs } = helper(held);
    state.ready = true;
    state.created = 900;
    const lifecycle = new ConptyLifecycle({ rootsFile: file, jobs });
    await lifecycle.prepare();
    const agent = { _$onProcessExit: (_exitCode: number) => {} };
    const proc = { pid: 4321, _agent: agent, kill() {}, resize() {} } as unknown as pty.IPty;
    const exited = vi.fn();
    const terminal = lifecycle.attach(
      { proc, startedAtMs: 4990, spawnedAtMs: 5010 },
      { cols: 80, rows: 24 },
      { size: () => ({ cols: 80, rows: 24 }), exited },
    );
    await vi.waitFor(() => expect(readPtyRoots(file)?.roots[0]?.host).toEqual(held.host));

    // The root exits (node-pty's own callback), then a SIGKILL brings the
    // deadline forward: the exit is reported while the teardown still runs.
    agent._$onProcessExit(0);
    terminal.stop('SIGKILL');
    await vi.waitFor(() => expect(exited).toHaveBeenCalledWith(0), { timeout: 2000 });
    expect(released).not.toHaveBeenCalled();
    expect(readPtyRoots(file)?.roots).toEqual([
      expect.objectContaining({
        pid: 4321,
        createdAtMs: 5000,
        host: held.host,
        exitedAtMs: expect.any(Number),
      }),
    ]);

    finishScan({ rootAlive: false, hostAlive: false, members: [] });
    await lifecycle.settle(2000);
    expect(released).toHaveBeenCalled();
    expect(readPtyRoots(file)?.roots).toEqual([]);
  });
});
