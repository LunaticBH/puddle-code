/**
 * Neither the frontend gateway nor the daemon cuts off a request body that is
 * still arriving (memory and history M5 review, application 28.77). Node's
 * `requestTimeout` defaults to five minutes and covers receiving the whole
 * body, so an export upload over a slow SSH tunnel would get 408 partway
 * through. Both servers take Node server options from tests: here a 150 ms
 * request timeout checked every 25 ms stands in for the five minutes, and a
 * body trickled for about half a second must still arrive whole. The timer is
 * Node's own, so the test shortens the timeout rather than faking a clock.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startDaemon, type RunningDaemon } from '../../../daemon/test/helpers/authorised-daemon.js';
import { startUiServer, type UiServer } from '../../src/lib/serve/ui-server.js';

/** Stands in for Node's five-minute default. */
const SHORT_TIMEOUTS = { requestTimeout: 150, connectionsCheckingInterval: 25 };
const TRICKLE_STEPS = 10;
const TRICKLE_MS = 50;

let daemon: RunningDaemon;
let ui: UiServer;
let credential: string;
const folders: string[] = [];

function temporary(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  folders.push(dir);
  return dir;
}

beforeAll(async () => {
  daemon = await startDaemon({
    home: temporary('puddle-cli-timeout-home-'),
    port: 0,
    adapters: [],
    version: 'cli-test',
    http: SHORT_TIMEOUTS,
  });
  const assets = temporary('puddle-cli-timeout-assets-');
  writeFileSync(join(assets, 'index.html'), '<!doctype html><title>puddle</title>');
  mkdirSync(join(assets, 'assets'));
  ui = await startUiServer({
    assetsDir: assets,
    identity: 'local',
    authHome: daemon.paths.home,
    authority: daemon.connection,
    port: 0,
    target: { host: '127.0.0.1', port: daemon.port },
    http: SHORT_TIMEOUTS,
  });
  const invitation = new URLSearchParams(new URL(ui.createInvitation()).hash.slice(1)).get(
    'invite',
  );
  const response = await fetch(ui.origin + '/frontend/bootstrap', {
    method: 'POST',
    headers: { origin: ui.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ invitation }),
  });
  credential = ((await response.json()) as { credential: string }).credential;
});

afterAll(async () => {
  await ui?.close();
  await daemon?.stop();
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** POSTs a profile creation body one slice at a time, `TRICKLE_MS` apart. */
function trickle(
  port: number,
  headers: Record<string, string>,
  name: string,
): Promise<{ status: number; body: string }> {
  const text = JSON.stringify({ name });
  const slices: string[] = [];
  const step = Math.ceil(text.length / TRICKLE_STEPS);
  for (let at = 0; at < text.length; at += step) slices.push(text.slice(at, at + step));
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/api/profiles',
        headers: {
          ...headers,
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(text)),
        },
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => (body += chunk));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
        response.on('error', reject);
      },
    );
    request.on('error', reject);
    const next = () => {
      const slice = slices.shift();
      if (slice === undefined) return request.end();
      request.write(slice);
      setTimeout(next, TRICKLE_MS);
    };
    next();
  });
}

it('lets the daemon receive a body that arrives for longer than its request timeout', async () => {
  const reply = await trickle(
    daemon.port,
    { authorization: `Bearer ${daemon.token}` },
    'slow-direct',
  );
  expect(reply.status).toBe(201);
  expect(JSON.parse(reply.body)).toMatchObject({ name: 'slow-direct' });
});

it('lets the gateway pass on a body that arrives for longer than its request timeout', async () => {
  const reply = await trickle(
    ui.port,
    {
      host: `localhost:${ui.port}`,
      origin: ui.origin,
      authorization: `Bearer ${credential}`,
    },
    'slow-gateway',
  );
  expect(reply.status).toBe(201);
  expect(JSON.parse(reply.body)).toMatchObject({ name: 'slow-gateway' });
});
