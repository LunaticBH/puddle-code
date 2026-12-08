import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import type { RuntimeBinding, RuntimeStore } from '../../../src/db/stores/runtimes.js';
import type { RuntimeClient } from '../../../src/runtime/transport/client.js';

// Owners are fakes held by this test: nothing here connects to a real process.
const owners = vi.hoisted(() => ({
  connect: null as null | ((id: string) => Promise<unknown>),
}));
vi.mock('../../../src/runtime/ownership/discovery.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  connectRuntimeOwner: (_home: string, identity: { runtime_id: string }) =>
    owners.connect!(identity.runtime_id),
}));
const { RuntimeConnections } = await import('../../../src/runtime/transport/connections.js');

afterEach(() => {
  vi.useRealTimers();
});

class FakeOwner extends EventEmitter {
  state = { build: '0.4.0', protocol: { major: 1, minor: 0 } };
  close() {}
}

it('sees each of ten sequential stops retire within the stop confirmation window', async () => {
  vi.useFakeTimers();
  const rows = Array.from(
    { length: 10 },
    () =>
      ({
        runtime_id: randomUUID(),
        build: '0.4.0',
        protocol_major: 1,
        protocol_minor: 0,
        state: 'running',
        role: 'session',
      }) as RuntimeBinding,
  );
  const requested = new Set<string>();
  const clients = new Map<string, FakeOwner>();
  owners.connect = async (id) => {
    const row = rows.find((candidate) => candidate.runtime_id === id)!;
    if (requested.has(id) || row.state !== 'running') throw new Error('owner has exited');
    const client = new FakeOwner();
    clients.set(id, client);
    return client;
  };
  const retiredAt = new Map<string, number>();
  const store = {
    live: () => rows.filter((row) => row.state === 'running'),
    get: (id: string) => rows.find((row) => row.runtime_id === id) ?? null,
    stopRequested: (id: string) => requested.has(id),
  } as unknown as RuntimeStore;
  const connections = new RuntimeConnections(
    '/fixture/home',
    store,
    {
      // The reconciler's retirement: a stopped owner that is gone is recorded as exited.
      missing: async (id) => {
        if (!requested.has(id)) return false;
        store.get(id)!.state = 'exited';
        retiredAt.set(id, Date.now());
        return true;
      },
    },
    { record: { id: randomUUID(), epoch: 1 }, release() {} } as never,
  );
  await connections.connect();
  expect(rows.every((row) => connections.get(row.runtime_id))).toBe(true);
  for (const row of rows) {
    // RuntimeControls.stop persists the request before its one send, then the owner exits.
    requested.add(row.runtime_id);
    const stoppedAt = Date.now();
    clients.get(row.runtime_id)!.emit('disconnected');
    for (let waited = 0; waited < 15_000 && !retiredAt.has(row.runtime_id); waited += 250)
      await vi.advanceTimersByTimeAsync(250);
    expect(retiredAt.get(row.runtime_id)! - stoppedAt).toBeLessThanOrEqual(1250);
    // Unrelated time passes between stops, as when the owner stops them one at a time.
    await vi.advanceTimersByTimeAsync(100);
  }
  await connections.close();
});

it('keeps the growing backoff for an owner that disconnects without a stop request', async () => {
  vi.useFakeTimers();
  const row = {
    runtime_id: randomUUID(),
    build: '0.4.0',
    protocol_major: 1,
    protocol_minor: 0,
    state: 'running',
    role: 'session',
  } as RuntimeBinding;
  let client: FakeOwner | null = null;
  let attempts = 0;
  owners.connect = async () => {
    attempts++;
    if (client) throw new Error('owner unreachable');
    client = new FakeOwner();
    return client;
  };
  const store = {
    live: () => [row],
    get: () => row,
    stopRequested: () => false,
  } as unknown as RuntimeStore;
  const connections = new RuntimeConnections(
    '/fixture/home',
    store,
    { missing: async () => false },
    { record: { id: randomUUID(), epoch: 1 }, release() {} } as never,
  );
  await connections.connect();
  (client as unknown as RuntimeClient & EventEmitter).emit('disconnected');
  await vi.advanceTimersByTimeAsync(1000);
  expect(attempts).toBe(2);
  await vi.advanceTimersByTimeAsync(1999);
  expect(attempts).toBe(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(attempts).toBe(3);
  await connections.close();
});
