import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import {
  READ_ADMISSION_WAIT_MS,
  reserveWhenAdmitted,
} from '../../../src/runtime/resources/admission-wait.js';
import { RuntimeBufferBudget } from '../../../src/runtime/resources/budget.js';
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
  const reserved = reserveWhenAdmitted(f.work, 40);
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
  expect(await reserveWhenAdmitted(f.work, 40)).toBeNull();
  expect(wait).toHaveBeenCalledTimes(1);
  expect(await wait.mock.results[0]!.value).toBe(false);
  expect(f.ledger.grants.size).toBe(0);
});

it('refuses once the bounded wait ends while the grant change stays unresolved', async () => {
  vi.useFakeTimers();
  const f = owner();
  f.ledger.busy = true;
  let clock = 0;
  const reserved = reserveWhenAdmitted(f.work, 40, { now: () => clock });
  for (let waited = 0; waited <= READ_ADMISSION_WAIT_MS; waited += 25) {
    clock += 25;
    await vi.advanceTimersByTimeAsync(25);
  }
  expect(await reserved).toBeNull();
  expect(f.allowance.usedBytes).toBe(0);
  expect(f.ledger.grants.size).toBe(0);
});
