import { describe, expect, it } from 'vitest';
import type { SupervisorResponseV2, SupervisorV2Verb } from '@puddle/shared';
import type { SupervisorServiceAnswer, WindowsProcess } from '@puddle/shared/node/platform';
import {
  currentSupervisor,
  sameSupervisor,
  supervisorEnded,
  supervisorShutDown,
  waitForProof,
  type WindowsStopProbes,
} from '../../../../src/host/supervision/windows/stop.js';

/**
 * The proven-stop checks that Windows host removal and Shut down share (shut down P5a),
 * on every OS. The supervisor, the pipes and the process table are stand-ins: nothing here
 * reaches a pipe or a process, and nothing is ever ended.
 */

const HOME = 'C:\\Users\\someone\\.puddle';
const PID = 4242;
const CREATED = 1_700_000_000_000;

const service = {
  state: 'stopped' as const,
  pid: null,
  created_at_ms: null,
  restarts: 0,
  given_up: false,
};

function reply(fields: Partial<SupervisorResponseV2> = {}): SupervisorResponseV2 {
  return {
    t: 'supervisor',
    v: 2,
    proof: 'a'.repeat(64),
    pid: PID,
    created_at_ms: CREATED,
    stopping: false,
    contained: false,
    daemon: service,
    connector: service,
    ...fields,
  };
}

function probes(state: {
  answer?: SupervisorServiceAnswer;
  hostPipe?: boolean;
  alive?: boolean;
  table?: WindowsProcess[];
}): WindowsStopProbes & { asked: SupervisorV2Verb[] } {
  const asked: SupervisorV2Verb[] = [];
  return {
    asked,
    supervisor: async (_home, t) => {
      asked.push(t);
      return state.answer ?? { kind: 'absent' };
    },
    hostPipeServed: async () => state.hostPipe ?? false,
    processes: async () => state.table ?? [],
    alive: () => state.alive ?? false,
  };
}

const entry = (createdAtMs: number | null): WindowsProcess =>
  ({ pid: PID, createdAtMs }) as unknown as WindowsProcess;

describe('supervisorEnded', () => {
  it('is ended when nothing was reviewed, or the pid is dead', async () => {
    expect(await supervisorEnded(probes({ alive: true }), null)).toBe(true);
    expect(
      await supervisorEnded(probes({ alive: false }), { pid: PID, created_at_ms: CREATED }),
    ).toBe(true);
  });

  it('is not ended while the pid lives with the same creation time', async () => {
    const p = probes({ alive: true, table: [entry(CREATED)] });
    expect(await supervisorEnded(p, { pid: PID, created_at_ms: CREATED })).toBe(false);
  });

  it('never takes a live pid for a reused one without a recorded creation time', async () => {
    const p = probes({ alive: true, table: [entry(CREATED + 5000)] });
    expect(await supervisorEnded(p, { pid: PID, created_at_ms: null })).toBe(false);
  });

  it('is ended when the pid now names another process, or none in the table', async () => {
    const reused = probes({ alive: true, table: [entry(CREATED + 5000)] });
    expect(await supervisorEnded(reused, { pid: PID, created_at_ms: CREATED })).toBe(true);
    const missing = probes({ alive: true, table: [] });
    expect(await supervisorEnded(missing, { pid: PID, created_at_ms: CREATED })).toBe(true);
  });
});

describe('supervisorShutDown', () => {
  const reviewed = { pid: PID, created_at_ms: CREATED };

  it('is proven only with both pipes absent and the reviewed process gone', async () => {
    const p = probes({ answer: { kind: 'absent' }, hostPipe: false, alive: false });
    expect(await supervisorShutDown(HOME, p, reviewed)).toBe(true);
    expect(p.asked).toEqual(['daemon']);
  });

  it('is not proven while a supervisor still answers', async () => {
    const p = probes({ answer: { kind: 'proven', reply: reply({ stopping: true }) } });
    expect(await supervisorShutDown(HOME, p, reviewed)).toBe(false);
  });

  it('is not proven while the host pipe is still served', async () => {
    const p = probes({ answer: { kind: 'absent' }, hostPipe: true, alive: false });
    expect(await supervisorShutDown(HOME, p, reviewed)).toBe(false);
  });

  it('is not proven while the reviewed process still runs', async () => {
    const p = probes({ answer: { kind: 'absent' }, alive: true, table: [entry(CREATED)] });
    expect(await supervisorShutDown(HOME, p, reviewed)).toBe(false);
  });
});

describe('currentSupervisor', () => {
  it('reads null only when no supervisor serves the pipe', async () => {
    expect(await currentSupervisor(HOME, probes({ answer: { kind: 'absent' } }))).toBeNull();
    const proven = reply();
    expect(
      await currentSupervisor(HOME, probes({ answer: { kind: 'proven', reply: proven } })),
    ).toEqual(proven);
  });

  it('refuses a foreign, silent or version 1 supervisor', async () => {
    for (const kind of ['foreign', 'unavailable'] as const)
      await expect(currentSupervisor(HOME, probes({ answer: { kind } }))).rejects.toThrow(
        `The home's supervisor is ${kind}`,
      );
    await expect(
      currentSupervisor(
        HOME,
        probes({
          answer: {
            kind: 'proven',
            reply: { t: 'error', proof: 'a'.repeat(64), code: 'unsupported' },
          },
        }),
      ),
    ).rejects.toThrow('cannot report its daemon');
  });

  it('matches the reviewed supervisor by pid and, when recorded, creation time', () => {
    expect(sameSupervisor(reply(), { pid: PID, created_at_ms: CREATED })).toBe(true);
    expect(sameSupervisor(reply(), { pid: PID, created_at_ms: null })).toBe(true);
    expect(sameSupervisor(reply(), { pid: PID + 1, created_at_ms: CREATED })).toBe(false);
    expect(sameSupervisor(reply(), { pid: PID, created_at_ms: CREATED + 1 })).toBe(false);
  });
});

describe('waitForProof', () => {
  it('returns at the first proof and fails at its deadline, on an injected clock', async () => {
    let clock = 0;
    const sleeps: number[] = [];
    const time = {
      now: () => clock,
      sleep: async (ms: number) => {
        sleeps.push(ms);
        clock += ms;
      },
    };
    let checks = 0;
    await waitForProof(time, 15_000, async () => ++checks === 3, 'unconfirmed');
    expect(checks).toBe(3);
    expect(sleeps).toEqual([100, 100]);
    clock = 0;
    await expect(waitForProof(time, 1000, async () => false, 'unconfirmed')).rejects.toThrow(
      'unconfirmed',
    );
    expect(clock).toBe(1000);
  });
});
