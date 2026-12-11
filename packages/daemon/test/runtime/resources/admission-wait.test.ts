import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import {
  READ_ADMISSION_WAIT_MS,
  ReadAdmissionWindow,
  reserveWhenAdmitted,
} from '../../../src/runtime/resources/admission-wait.js';
import { RuntimeBufferBudget } from '../../../src/runtime/resources/budget.js';
import { RuntimeRequestQueue } from '../../../src/runtime/transport/requests.js';
import { RuntimeHostAllowance } from '../../../src/runtime/resources/host/allowance.js';

afterEach(() => {
  vi.useRealTimers();
});

const identity = () => ({
  runtime_id: randomUUID(),
  incarnation: randomUUID(),
  launch_id: randomUUID(),
});
type Identity = ReturnType<typeof identity>;

/**
 * A ledger whose writes can meet another writer (`busy`): the CAS throws
 * without changing anything, as SQLITE_BUSY does, leaving the owner's grant
 * change unresolved until it observes the ledger again.
 */
class Ledger {
  readonly grants = new Map<string, { revision: number; bytes: number }>();
  busy = false;
  writes = 0;
  constructor(readonly capacity: number) {}
  readGrant(owner: Identity) {
    const grant = this.grants.get(owner.runtime_id);
    return grant ? { ...grant } : null;
  }
  compareGrant(owner: Identity, revision: number, bytes: number) {
    this.writes++;
    if (this.busy) throw Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
    const previous = this.grants.get(owner.runtime_id) ?? { revision: 0, bytes: 0 };
    const total = [...this.grants.values()].reduce((sum, grant) => sum + grant.bytes, 0);
    if (previous.revision !== revision || total - previous.bytes + bytes > this.capacity)
      return null;
    const next = { revision: revision + 1, bytes };
    this.grants.set(owner.runtime_id, next);
    return { ...next };
  }
}

function owner(capacity = 100) {
  const ledger = new Ledger(capacity);
  const allowance = new RuntimeHostAllowance(ledger, identity(), 10, 0);
  const work = new RuntimeBufferBudget({ bytes: 80, count: 2 }, allowance);
  return { ledger, allowance, work };
}

it('yields while a grant change meets another writer, then admits the read', async () => {
  vi.useFakeTimers();
  const f = owner();
  f.ledger.busy = true;
  const reserved = reserveWhenAdmitted(f.work, 40, new ReadAdmissionWindow(() => 1));
  // The first attempt met the other writer; the read waits rather than refusing.
  expect(f.ledger.writes).toBe(1);
  f.ledger.busy = false;
  await vi.advanceTimersByTimeAsync(25);
  const release = await reserved;
  expect(release).toBeTypeOf('function');
  expect(f.allowance.usedBytes).toBe(40);
  release!();
  expect(f.allowance.usedBytes).toBe(0);
});

it('refuses definitive exhaustion at once, without yielding', async () => {
  vi.useFakeTimers();
  const f = owner(30);
  const wait = vi.spyOn(f.work, 'waitForAdmission');
  expect(await reserveWhenAdmitted(f.work, 40, new ReadAdmissionWindow(() => 1))).toBeNull();
  expect(wait).toHaveBeenCalledTimes(1);
  expect(await wait.mock.results[0]!.value).toBe(false);
  expect(f.ledger.grants.size).toBe(0);
});

it('refuses once the bounded wait ends while the grant change stays unresolved', async () => {
  vi.useFakeTimers();
  const f = owner();
  f.ledger.busy = true;
  let clock = 0;
  const reserved = reserveWhenAdmitted(
    f.work,
    40,
    new ReadAdmissionWindow(
      () => 1,
      () => clock,
    ),
  );
  for (let waited = 0; waited <= READ_ADMISSION_WAIT_MS; waited += 25) {
    clock += 25;
    await vi.advanceTimersByTimeAsync(25);
  }
  expect(await reserved).toBeNull();
  expect(f.allowance.usedBytes).toBe(0);
  expect(f.ledger.grants.size).toBe(0);
});

/**
 * One owner connection's serial queue, as RuntimeHost builds it: three reads
 * and then an input, while another owner keeps the grant change unresolved.
 * The injected clock moves with the fake timers; nothing waits for real.
 */
function connection() {
  vi.useFakeTimers();
  const f = owner();
  f.ledger.busy = true;
  let clock = 0;
  const queue = new RuntimeRequestQueue(
    new RuntimeBufferBudget({ bytes: 1024, count: 16 }),
    () => true,
    vi.fn(),
  );
  const window = new ReadAdmissionWindow(
    () => queue.depth,
    () => clock,
  );
  const outcomes: Array<{ what: string; at: number }> = [];
  const read = (what: string) =>
    queue.enqueue(1, async () => {
      const release = await reserveWhenAdmitted(f.work, 40, window);
      release?.();
      outcomes.push({ what: release ? what : `${what} refused`, at: clock });
    });
  const input = () =>
    queue.enqueue(1, async () => {
      outcomes.push({ what: 'input', at: clock });
    });
  const advance = async (ms: number) => {
    for (let waited = 0; waited < ms; waited += 25) {
      clock += 25;
      await vi.advanceTimersByTimeAsync(25);
    }
  };
  return { f, queue, read, input, advance, outcomes };
}

it('bounds the wait of all queued reads together, so input behind them waits one bound at most', async () => {
  const c = connection();
  c.read('agent snapshot');
  c.read('shell snapshot');
  c.read('second shell snapshot');
  c.input();
  await c.advance(READ_ADMISSION_WAIT_MS + 100);
  await c.queue.settled;
  expect(c.outcomes.map((o) => o.what)).toEqual([
    'agent snapshot refused',
    'shell snapshot refused',
    'second shell snapshot refused',
    'input',
  ]);
  // The later reads found the shared bound already spent and refused at once.
  expect(c.outcomes.at(-1)!.at).toBeLessThanOrEqual(READ_ADMISSION_WAIT_MS + 25);
});

it('gives a read a fresh bound once the queue it delayed has drained', async () => {
  const c = connection();
  c.read('first');
  c.input();
  await c.advance(READ_ADMISSION_WAIT_MS + 100);
  await c.queue.settled;
  // Nothing else was queued behind this read, so it may wait again in full.
  c.read('later');
  await c.advance(100);
  c.f.ledger.busy = false;
  await c.advance(50);
  await c.queue.settled;
  expect(c.outcomes.map((o) => o.what)).toEqual(['first refused', 'input', 'later']);
});
