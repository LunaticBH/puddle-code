import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  runtimeSupervisorSchema,
  type RuntimeIdentity,
  type SupervisorResponse,
} from '@puddle/shared';
import type { SupervisorAnswer } from '@puddle/shared/node/platform';
import { serviceIsRemoved } from '../../../src/host/supervision/removed.js';
import { selectRuntimeSupervisor } from '../../../src/runtime/lifecycle/lifetime.js';
import {
  detachedRuntimeCommandLine,
  dispatchDetachedRuntime,
} from '../../../src/runtime/lifecycle/process.js';
import {
  removeRuntimeService,
  runtimeServiceName,
  startRuntimeService,
} from '../../../src/runtime/lifecycle/supervisor.js';
import type { WindowsSupervisorClient } from '../../../src/runtime/lifecycle/windows.js';
import { readRuntimeJson, runtimeDirectory } from '../../../src/runtime/ownership/storage.js';

/**
 * The daemon's choice, dispatch and removal of Windows owners (stage 2 plan,
 * S2-9), with an injected platform and supervisor client, on every OS. The
 * real launches are in windows-daemon.test.ts.
 */

const homes: string[] = [];
afterEach(() => {
  for (const made of homes.splice(0)) rmSync(made, { recursive: true, force: true });
});

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'puddle-windows-launch-'));
  homes.push(home);
  const entryPath = join(home, 'puddler.mjs');
  writeFileSync(entryPath, '', { mode: 0o600 });
  const identity: RuntimeIdentity = {
    runtime_id: randomUUID(),
    incarnation: randomUUID(),
    launch_id: randomUUID(),
    profile_id: '1111111111',
    project_id: '2222222222',
    session_id: randomUUID(),
    canonical_worktree_path: home,
  };
  return { home, entryPath, identity };
}

function reply(fields: Partial<SupervisorResponse> = {}): SupervisorAnswer {
  return {
    kind: 'proven',
    reply: {
      t: 'supervisor',
      v: 1,
      proof: 'a'.repeat(64),
      pid: 4242,
      created_at_ms: null,
      stopping: false,
      contained: false,
      ...fields,
    },
  };
}

/** A supervisor client answering each verb from `answers`, recording what it was asked. */
function client(answers: Partial<Record<string, SupervisorAnswer | SupervisorAnswer[]>>) {
  const calls: Array<{ verb: string; runtimeId?: string }> = [];
  const ask = vi.fn<WindowsSupervisorClient>(async (_home, verb, options) => {
    calls.push({ verb, ...(options?.runtimeId ? { runtimeId: options.runtimeId } : {}) });
    const answer = answers[verb];
    const next = Array.isArray(answer) ? answer.shift() : answer;
    if (!next) throw new Error(`unexpected ${verb}`);
    return next;
  });
  return { ask, calls };
}

describe('selectRuntimeSupervisor on Windows', () => {
  it.each([
    ['a proven supervisor', reply(), 'windows'],
    ['no supervisor pipe', { kind: 'absent' } as const, 'detached'],
  ] as const)('chooses for %s', async (_name, answer, kind) => {
    const { home } = fixture();
    const { ask, calls } = client({ status: answer });
    const run = vi.fn();
    expect(await selectRuntimeSupervisor(home, run, { platform: 'win32', supervisor: ask })).toBe(
      kind,
    );
    expect(calls).toEqual([{ verb: 'status' }]);
    // No service manager or installation marker is consulted on Windows.
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    ['foreign', { kind: 'foreign' } as const],
    ['unavailable', { kind: 'unavailable' } as const],
    ['contained', reply({ contained: true })],
    ['stopping', reply({ stopping: true })],
    [
      'answering unsupported',
      {
        kind: 'proven',
        reply: { t: 'error', proof: 'a'.repeat(64), code: 'unsupported' },
      } as const,
    ],
  ] as const)('refuses a supervisor that is %s, never routing around it', async (_name, answer) => {
    const { home } = fixture();
    // An installation marker that POSIX would honour changes nothing here.
    writeFileSync(join(home, 'supervisor'), 'nohup', { mode: 0o600 });
    const { ask } = client({ status: answer });
    await expect(
      selectRuntimeSupervisor(home, vi.fn(), { platform: 'win32', supervisor: ask }),
    ).rejects.toThrow();
  });

  it('leaves the POSIX selection to the service manager', async () => {
    const { home } = fixture();
    const { ask } = client({});
    const run = vi.fn(async () => ({ exitCode: 0, stdout: '', stderr: '' }));
    // On a Windows host the POSIX branch finds no manager and throws, as before.
    const kind = await selectRuntimeSupervisor(home, run, {
      platform: 'linux',
      supervisor: ask,
    }).catch(() => null);
    expect(ask).not.toHaveBeenCalled();
    if (process.platform === 'linux' || process.platform === 'darwin') {
      expect(kind).toBe(process.platform === 'darwin' ? 'launchd' : 'systemd');
      expect(run).toHaveBeenCalled();
    }
  });
});

describe('a windows owner through the supervisor', () => {
  const start = (f: ReturnType<typeof fixture>, ask: WindowsSupervisorClient) =>
    startRuntimeService(f.home, f.identity, {
      kind: 'windows',
      nodePath: process.execPath,
      entryPath: f.entryPath,
      platform: 'win32',
      supervisor: ask,
    });

  it('records the attempt before one start-runtime, without a uid or definition file', async () => {
    const f = fixture();
    const file = join(runtimeDirectory(f.home, f.identity.runtime_id), 'supervisor.json');
    const seen: string[] = [];
    const ask = vi.fn<WindowsSupervisorClient>(async (_home, verb, options) => {
      seen.push(`${verb}:${options?.runtimeId}`);
      // The supervisor reads `dispatching` before it starts the owner.
      expect((readRuntimeJson(file) as { state: string }).state).toBe('dispatching');
      return reply({ outcome: 'accepted' });
    });
    // Windows has no getuid: dispatch must not need one.
    const getuid = Object.getOwnPropertyDescriptor(process, 'getuid');
    Object.defineProperty(process, 'getuid', { value: undefined, configurable: true });
    try {
      const record = await start(f, ask);
      expect(record).toMatchObject({
        kind: 'windows',
        domain: null,
        state: 'dispatched',
        name: runtimeServiceName(f.home, f.identity, 'windows'),
      });
      expect(seen).toEqual([`start-runtime:${f.identity.runtime_id}`]);
      expect(runtimeSupervisorSchema.parse(readRuntimeJson(file)).state).toBe('dispatched');
      // A repeated call returns the recorded attempt and asks nothing.
      expect(await start(f, ask)).toEqual(record);
      expect(ask).toHaveBeenCalledOnce();
      expect(
        existsSync(join(runtimeDirectory(f.home, f.identity.runtime_id), 'runtime.plist')),
      ).toBe(false);
    } finally {
      if (getuid) Object.defineProperty(process, 'getuid', getuid);
      else delete (process as { getuid?: unknown }).getuid;
    }
  });

  it('waits for start-runtime past the client default, within the supervisor answer bound', async () => {
    // The supervisor answers only once its serial launch queue reaches this
    // owner (each launch queries the process table), so the 5 s client
    // default would turn an accepted, queued start into `unavailable`.
    const f = fixture();
    const timeouts: Array<number | undefined> = [];
    const ask = vi.fn<WindowsSupervisorClient>(async (_home, _verb, options) => {
      timeouts.push(options?.timeoutMs);
      return reply({ outcome: 'accepted' });
    });
    await start(f, ask);
    expect(timeouts).toHaveLength(1);
    expect(timeouts[0]).toBeGreaterThanOrEqual(30_000);
    // The supervisor keeps an answering socket open for 120 s.
    expect(timeouts[0]).toBeLessThan(120_000);
  });

  it.each([
    ['refused', reply({ outcome: 'refused', message: 'contained' })],
    ['foreign', { kind: 'foreign' } as const],
    ['absent', { kind: 'absent' } as const],
  ] as const)('keeps a %s start dispatching and never asks again', async (_name, answer) => {
    const f = fixture();
    const { ask } = client({ 'start-runtime': answer });
    await expect(start(f, ask)).rejects.toThrow();
    const file = join(runtimeDirectory(f.home, f.identity.runtime_id), 'supervisor.json');
    expect(runtimeSupervisorSchema.parse(readRuntimeJson(file)).state).toBe('dispatching');
    // The recorded, uncertain attempt is returned, never dispatched a second time.
    expect((await start(f, ask)).state).toBe('dispatching');
    expect(ask).toHaveBeenCalledOnce();
  });

  it('refuses the windows kind off Windows before recording anything', async () => {
    const f = fixture();
    const { ask } = client({});
    await expect(
      startRuntimeService(f.home, f.identity, {
        kind: 'windows',
        nodePath: process.execPath,
        entryPath: f.entryPath,
        platform: 'linux',
        supervisor: ask,
      }),
    ).rejects.toThrow('unavailable on this host');
    expect(ask).not.toHaveBeenCalled();
    expect(
      existsSync(join(runtimeDirectory(f.home, f.identity.runtime_id), 'supervisor.json')),
    ).toBe(false);
  });

  it('removes an inactive owner only once the supervisor stopped, reaped and no longer lists it', async () => {
    const f = fixture();
    await start(f, client({ 'start-runtime': reply({ outcome: 'accepted' }) }).ask);
    const id = f.identity.runtime_id;
    const live = { runtime_id: id, pid: 7, created_at_ms: 1, state: 'running' as const };
    const exited = { ...live, state: 'exited' as const, exit_code: 0 };
    const { ask, calls } = client({
      'stop-runtime': [
        reply({ outcome: 'refused', message: 'consoles not reaped (kept)' }),
        reply({ outcome: 'accepted' }),
        reply({ outcome: 'already' }),
        reply({ outcome: 'already' }),
      ],
      runtimes: [
        reply({ runtimes: [live] }),
        reply({ runtimes: [exited] }),
        reply({ runtimes: [] }),
      ],
    });
    const file = join(runtimeDirectory(f.home, id), 'supervisor.json');
    const options = { supervisor: ask };
    // A refusal (consoles not reaped) keeps the record and asks nothing more.
    await expect(
      removeRuntimeService(f.home, f.identity, undefined, undefined, options),
    ).rejects.toThrow('unconfirmed');
    expect(calls.map(({ verb }) => verb)).toEqual(['stop-runtime']);
    expect(existsSync(join(runtimeDirectory(f.home, id), 'retired.json'))).toBe(true);
    // Accepted, but still listed live: unconfirmed.
    await expect(
      removeRuntimeService(f.home, f.identity, undefined, undefined, options),
    ).rejects.toThrow('unconfirmed');
    expect(runtimeSupervisorSchema.parse(readRuntimeJson(file)).state).toBe('dispatched');
    expect(await removeRuntimeService(f.home, f.identity, undefined, undefined, options)).toBe(
      'removed',
    );
    expect(runtimeSupervisorSchema.parse(readRuntimeJson(file)).state).toBe('removed');
    expect(await removeRuntimeService(f.home, f.identity, undefined, undefined, options)).toBe(
      'removed',
    );
    expect(calls.every((call) => call.verb === 'runtimes' || call.runtimeId === id)).toBe(true);
  });

  it('counts an absent supervisor as removed, and never a foreign or silent one', async () => {
    const f = fixture();
    await start(f, client({ 'start-runtime': reply({ outcome: 'accepted' }) }).ask);
    for (const kind of ['foreign', 'unavailable'] as const) {
      const { ask } = client({ 'stop-runtime': { kind } });
      await expect(
        removeRuntimeService(f.home, f.identity, undefined, undefined, { supervisor: ask }),
      ).rejects.toThrow('unconfirmed');
    }
    const { ask } = client({ 'stop-runtime': { kind: 'absent' }, runtimes: { kind: 'absent' } });
    expect(
      await removeRuntimeService(f.home, f.identity, undefined, undefined, { supervisor: ask }),
    ).toBe('removed');
  });

  it('keeps a live owner protected by its claims', async () => {
    const f = fixture();
    await start(f, client({ 'start-runtime': reply({ outcome: 'accepted' }) }).ask);
    const { acquireHostClaim } = await import('../../../src/security/claims.js');
    const owner = acquireHostClaim(f.home, `runtime:${f.identity.runtime_id}`);
    const { ask } = client({});
    try {
      expect(
        await removeRuntimeService(f.home, f.identity, undefined, undefined, { supervisor: ask }),
      ).toBe('owned');
      expect(ask).not.toHaveBeenCalled();
    } finally {
      owner.release();
    }
  });

  it('answers serviceIsRemoved for a windows target from the supervisor list', async () => {
    const f = fixture();
    const id = f.identity.runtime_id;
    const target = {
      kind: 'windows' as const,
      name: runtimeServiceName(f.home, f.identity, 'windows'),
      domain: null,
    };
    const live = { runtime_id: id, pid: 7, created_at_ms: 1, state: 'stopping' as const };
    const other = { ...live, runtime_id: randomUUID() };
    const cases: Array<[SupervisorAnswer, boolean]> = [
      [reply({ runtimes: [live] }), false],
      [reply({ runtimes: [other] }), true],
      [reply({ runtimes: [{ ...live, state: 'exited', exit_code: null }] }), true],
      [reply(), false],
      [{ kind: 'absent' }, true],
      [{ kind: 'foreign' }, false],
      [{ kind: 'unavailable' }, false],
    ];
    for (const [answer, removed] of cases) {
      const { ask } = client({ runtimes: answer });
      expect(await serviceIsRemoved(f.home, target, undefined, ask)).toBe(removed);
    }
    await expect(
      serviceIsRemoved(f.home, { ...target, name: 'puddler-x.process' }, undefined, client({}).ask),
    ).rejects.toThrow('Invalid Windows runtime target');
  });
});

describe('a detached Windows owner', () => {
  it('is created through WMI with the programme quoted and each argument quoted as libuv does', async () => {
    const f = fixture();
    const record = runtimeSupervisorSchema.parse({
      format: 1,
      identity: f.identity,
      kind: 'detached',
      name: `puddler-0123abcd-${f.identity.runtime_id}.process`,
      domain: null,
      node_path: 'C:\\Program Files\\nodejs\\node.exe',
      entry_path: 'C:\\Users\\a b\\puddle\\bin\\versions\\0.5.0\\daemon\\puddler.mjs',
      state: 'dispatching',
    });
    const home = "C:\\Users\\o'brien\\.puddle";
    const line = detachedRuntimeCommandLine(home, record);
    expect(line).toBe(
      `"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\a b\\puddle\\bin\\versions\\0.5.0\\daemon\\puddler.mjs" --home C:\\Users\\o'brien\\.puddle --runtime ${f.identity.runtime_id}`,
    );
    // A programme path is always quoted, even without a space.
    expect(
      detachedRuntimeCommandLine(home, { ...record, node_path: 'C:\\node\\node.exe' }),
    ).toMatch(/^"C:\\node\\node\.exe" /);
    const createProcess = vi.fn(async () => 1234);
    await dispatchDetachedRuntime(
      home,
      record,
      { PATH: 'ignored' },
      { platform: 'win32', createProcess },
    );
    expect(createProcess).toHaveBeenCalledWith(line, home);
  });

  it('refuses the launch when WMI refuses, without another kind of spawn', async () => {
    const f = fixture();
    const createProcess = vi.fn(async () => {
      throw new Error('WMI could not create the process (Access denied)');
    });
    const record = runtimeSupervisorSchema.parse({
      format: 1,
      identity: f.identity,
      kind: 'detached',
      name: `puddler-0123abcd-${f.identity.runtime_id}.process`,
      domain: null,
      node_path: process.execPath,
      entry_path: f.entryPath,
      state: 'dispatching',
    });
    await expect(
      dispatchDetachedRuntime(f.home, record, undefined, { platform: 'win32', createProcess }),
    ).rejects.toThrow('WMI');
  });

  it('records a detached attempt on Windows without a uid and dispatches it once', async () => {
    const f = fixture();
    const dispatchDetached = vi.fn(async () => {});
    const options = {
      kind: 'detached' as const,
      nodePath: process.execPath,
      entryPath: f.entryPath,
      platform: 'win32' as const,
      dispatchDetached,
    };
    const record = await startRuntimeService(f.home, f.identity, options);
    expect(record).toMatchObject({ kind: 'detached', domain: null, state: 'dispatched' });
    await startRuntimeService(f.home, f.identity, options);
    expect(dispatchDetached).toHaveBeenCalledOnce();
  });
});
