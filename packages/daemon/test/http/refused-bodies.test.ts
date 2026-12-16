/**
 * A refused request cannot hold its connection open by trickling a body (X2
 * review). Node's `requestTimeout` is 0 on the daemon so a multi-hour upload
 * is not cut, and Node keeps reading and dropping the body of a request it has
 * already answered. So a 401 or 403 whose body is still arriving gets a grace
 * time for that body, then its connection is closed. The grace timer is
 * injected: no test waits for it.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest, type ClientRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { REFUSED_BODY_GRACE_MS } from '../../src/http/refused-bodies.js';
import { startDaemon, type RunningDaemon } from '../helpers/authorised-daemon.js';

/** Timers the test fires by hand. */
const armed = new Map<number, () => void>();
const delays: number[] = [];
let next = 0;
const timers = {
  set: (callback: () => void, ms: number) => {
    armed.set(++next, callback);
    delays.push(ms);
    return next;
  },
  clear: (handle: unknown) => void armed.delete(handle as number),
};
function fire(): void {
  for (const [handle, callback] of [...armed]) {
    armed.delete(handle);
    callback();
  }
}

let daemon: RunningDaemon;
let home: string;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'puddle-refused-bodies-'));
  daemon = await startDaemon({
    home,
    port: 0,
    adapters: [],
    version: 'refused-bodies-test',
    refusedBodyTimers: timers,
  });
});

afterAll(async () => {
  await daemon?.stop();
  rmSync(home, { recursive: true, force: true });
});

/** A POST that declares `length` bytes and sends only the first ten. */
function trickled(headers: Record<string, string>): {
  request: ClientRequest;
  status: Promise<number>;
  closed: () => boolean;
} {
  let closed = false;
  const request = httpRequest({
    host: '127.0.0.1',
    port: daemon.port,
    method: 'POST',
    path: '/api/profiles',
    headers: { 'content-type': 'application/json', 'content-length': '100000', ...headers },
  });
  request.on('error', () => undefined);
  request.on('close', () => (closed = true));
  const status = new Promise<number>((resolve) => {
    request.on('response', (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
  });
  request.write('{"name":"x');
  return { request, status, closed: () => closed };
}

it('closes the connection of a refused request whose body is still arriving', async () => {
  const { request, status, closed } = trickled({});
  expect(await status).toBe(401);
  await vi.waitFor(() => expect(armed.size).toBe(1));
  expect(delays.at(-1)).toBe(REFUSED_BODY_GRACE_MS);
  // Another byte keeps nothing open.
  request.write(' ');
  expect(closed()).toBe(false);
  fire();
  await vi.waitFor(() => expect(closed()).toBe(true));
});

it('arms nothing for a request whose body has arrived', async () => {
  armed.clear();
  const done = new Promise<number>((resolve, reject) => {
    const body = '{}';
    const request = httpRequest(
      {
        host: '127.0.0.1',
        port: daemon.port,
        method: 'POST',
        path: '/api/profiles',
        headers: { 'content-type': 'application/json', 'content-length': String(body.length) },
      },
      (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      },
    );
    request.on('error', reject);
    request.end(body);
  });
  expect(await done).toBe(401);
  expect(armed.size).toBe(0);
});
