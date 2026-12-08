import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { killFrontends, terminateFrontend, type TerminateOptions } from '../../src/cli/detach.js';
import {
  isPidAlive,
  readFrontendRecord,
  writeFrontendRecord,
  type FrontendRecord,
} from '../../src/lib/registry.js';

/**
 * `puddle kill` and `refresh` stopping a frontend (stage 4 plan, S4-10). On
 * POSIX it is SIGTERM, then SIGKILL after the grace, as before. Windows has
 * no signal another process can catch, so there the frontend is asked over
 * its proven launcher pipe and only a process proven to be the recorded
 * frontend is ever forced. The Windows decisions run on every OS with every
 * process call injected; nothing here signals a real process except the
 * POSIX case, which stops a child it started.
 */

let home: string;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'puddle-terminate-'));
  process.env.PUDDLE_HOME = home;
});
afterAll(() => {
  delete process.env.PUDDLE_HOME;
  rmSync(home, { recursive: true, force: true });
});

const record = (over: Partial<FrontendRecord> = {}): FrontendRecord => ({
  target: 'local',
  pid: 4242,
  status: 'ready',
  startedAt: new Date().toISOString(),
  cliVersion: 'test',
  origin: 'http://localhost:7433',
  nonce: 'n',
  launcherPath: '\\\\.\\pipe\\puddle-launcher-test',
  ...over,
});

/** A Windows process world: `exits` says when the frontend ends (after the request, or never). */
function world(
  options: {
    identity?: Array<boolean | null>;
    verified?: boolean;
    exits?: 'on-request' | 'never';
    alive?: boolean;
  } = {},
) {
  let alive = options.alive ?? true;
  const identities = [...(options.identity ?? [true])];
  const calls: string[] = [];
  const seams: TerminateOptions = {
    platform: 'win32',
    graceMs: 50,
    alive: () => alive,
    identity: async () => {
      calls.push('identity');
      return identities.length > 1 ? identities.shift()! : identities[0]!;
    },
    verified: async () => {
      calls.push('verified');
      return options.verified ?? false;
    },
    requestShutdown: async (r) => {
      calls.push(`shutdown ${r.launcherPath}`);
      if (options.exits === 'on-request') alive = false;
    },
    force: (pid) => {
      calls.push(`force ${pid}`);
      alive = false;
    },
  };
  return { seams, calls };
}

describe('terminateFrontend on Windows', () => {
  it('asks over the launcher pipe and forces nothing when the frontend stops', async () => {
    writeFrontendRecord(record());
    const { seams, calls } = world({ exits: 'on-request' });
    await terminateFrontend(record(), seams);
    expect(calls).toEqual(['identity', 'shutdown \\\\.\\pipe\\puddle-launcher-test']);
    expect(readFrontendRecord('local')).toBeNull();
  });

  it('forces the proven frontend after the grace when it does not stop', async () => {
    writeFrontendRecord(record());
    const { seams, calls } = world({ exits: 'never' });
    await terminateFrontend(record(), seams);
    expect(calls).toEqual([
      'identity',
      'shutdown \\\\.\\pipe\\puddle-launcher-test',
      'identity',
      'force 4242',
    ]);
    expect(readFrontendRecord('local')).toBeNull();
  });

  it('forces a frontend still starting, which has no launcher pipe yet, once proven', async () => {
    const starting = record({ status: 'starting', launcherPath: undefined });
    writeFrontendRecord(starting);
    const { seams, calls } = world({ exits: 'never' });
    await terminateFrontend(starting, seams);
    expect(calls).toEqual(['identity', 'identity', 'force 4242']);
  });

  it('removes only the record when the pid names a younger process now', async () => {
    writeFrontendRecord(record());
    const { seams, calls } = world({ identity: [false] });
    await terminateFrontend(record(), seams);
    expect(calls).toEqual(['identity']);
    expect(readFrontendRecord('local')).toBeNull();
  });

  it('removes only the record when the pid is gone', async () => {
    writeFrontendRecord(record());
    const { seams, calls } = world({ alive: false });
    await terminateFrontend(record(), seams);
    expect(calls).toEqual([]);
    expect(readFrontendRecord('local')).toBeNull();
  });

  it('refuses a live pid it cannot prove, sending nothing and keeping the record', async () => {
    writeFrontendRecord(record());
    const { seams, calls } = world({ identity: [null], verified: false });
    await expect(terminateFrontend(record(), seams)).rejects.toMatchObject({
      code: 'frontend_launch_failed',
    });
    expect(calls).toEqual(['identity', 'verified']);
    expect(readFrontendRecord('local')?.pid).toBe(4242);
  });

  it('accepts the echoed nonce as proof when the process table cannot be read', async () => {
    writeFrontendRecord(record());
    const { seams, calls } = world({ identity: [null], verified: true, exits: 'on-request' });
    await terminateFrontend(record(), seams);
    expect(calls).toEqual(['identity', 'verified', 'shutdown \\\\.\\pipe\\puddle-launcher-test']);
  });

  it('never forces a pid that was reused during the grace', async () => {
    writeFrontendRecord(record());
    // Proven at first; after the grace the pid names a younger process.
    const { seams, calls } = world({ identity: [true, false], exits: 'never' });
    await terminateFrontend(record(), seams);
    expect(calls).toEqual(['identity', 'shutdown \\\\.\\pipe\\puddle-launcher-test', 'identity']);
  });

  it('refuses to force when the frontend can no longer be proven after the grace', async () => {
    writeFrontendRecord(record());
    const { seams, calls } = world({ identity: [true, null], verified: false, exits: 'never' });
    await expect(terminateFrontend(record(), seams)).rejects.toMatchObject({
      code: 'frontend_launch_failed',
    });
    expect(calls).not.toContain('force 4242');
    expect(readFrontendRecord('local')?.pid).toBe(4242);
  });

  it('forces after a refused shutdown request when the frontend is proven', async () => {
    writeFrontendRecord(record());
    const { seams, calls } = world({ exits: 'never' });
    seams.requestShutdown = async () => {
      calls.push('refused');
      throw new Error("The launcher pipe is not served by this home's frontend");
    };
    await terminateFrontend(record(), seams);
    expect(calls).toEqual(['identity', 'refused', 'identity', 'force 4242']);
  });
});

describe('puddle kill over several frontends', () => {
  it('stops the rest when one Windows frontend cannot be proven, then fails', async () => {
    const remote = record({ target: 'user@host', pid: 5151 });
    const local = record();
    writeFrontendRecord(remote);
    writeFrontendRecord(local);
    const unproven = world({ identity: [null], verified: false });
    const proven = world({ exits: 'on-request' });
    const warnings: string[] = [];
    const infos: string[] = [];
    const logger = { info: (m: string) => infos.push(m), warn: (m: string) => warnings.push(m) };
    await expect(
      killFrontends([remote, local], logger, (r) =>
        terminateFrontend(r, r.target === 'user@host' ? unproven.seams : proven.seams),
      ),
    ).rejects.toMatchObject({
      code: 'frontend_launch_failed',
      message: 'could not stop 1 of 2 frontends: user@host',
    });
    // The unproven one was sent nothing and keeps its record; the other stopped.
    expect(unproven.calls).toEqual(['identity', 'verified']);
    expect(proven.calls).toEqual(['identity', 'shutdown \\\\.\\pipe\\puddle-launcher-test']);
    expect(readFrontendRecord('user@host')?.pid).toBe(5151);
    expect(readFrontendRecord('local')).toBeNull();
    expect(warnings[0]).toContain('could not stop the frontend for user@host: cannot confirm');
    expect(infos).toEqual([expect.stringContaining('stopped the frontend for local')]);
  });

  it('keeps a single refusal as it was', async () => {
    const only = record();
    writeFrontendRecord(only);
    const unproven = world({ identity: [null], verified: false });
    const warnings: string[] = [];
    await expect(
      killFrontends([only], { info: () => {}, warn: (m) => warnings.push(m) }, (r) =>
        terminateFrontend(r, unproven.seams),
      ),
    ).rejects.toMatchObject({
      code: 'frontend_launch_failed',
      message: 'cannot confirm that pid 4242 is the frontend for local',
    });
    expect(warnings).toEqual([]);
  });
});

// POSIX keeps SIGTERM: a child that exits on it is gone without SIGKILL.
describe.runIf(process.platform !== 'win32')('terminateFrontend on POSIX', () => {
  it('stops the frontend with SIGTERM and removes its record', async () => {
    const child = spawn(
      process.execPath,
      ['-e', "process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1000)"],
      { stdio: 'ignore', windowsHide: true },
    );
    await new Promise((done) => setTimeout(done, 300));
    const exited = new Promise<NodeJS.Signals | number | null>((done) =>
      child.once('exit', (code, signal) => done(signal ?? code)),
    );
    const own = record({ pid: child.pid!, launcherPath: undefined });
    writeFrontendRecord(own);
    await terminateFrontend(own);
    expect(await exited).toBe(0);
    expect(isPidAlive(child.pid!)).toBe(false);
    expect(readFrontendRecord('local')).toBeNull();
  });
});
