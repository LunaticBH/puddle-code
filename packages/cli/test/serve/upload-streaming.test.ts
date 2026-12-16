/**
 * The frontend gateway streams a large /api request body to the daemon as it
 * arrives (memory and history M5, application 28.77): an export upload of
 * many GiB passes through it, so it must neither buffer the body nor cap it.
 * A real daemon fixture supplies the connection authority. The gateway is then
 * pointed at a stand-in daemon endpoint that counts what it received, so the
 * test can watch how far the client's sent bytes ever run ahead of it. The
 * daemon refuses an upload without Content-Length (X2), so the gateway must
 * pass the client's declared length on as it is.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startDaemon, type RunningDaemon } from '../../../daemon/test/helpers/authorised-daemon.js';
import { startUiServer, type UiServer } from '../../src/lib/serve/ui-server.js';

const MiB = 1024 * 1024;
const BODY_BYTES = 128 * MiB;
const CHUNK_BYTES = 64 * 1024;
/**
 * How far the client may run ahead of the daemon: socket and stream buffers on
 * both hops, not the body. Measured at about 2 MiB on Windows and 20 MiB on
 * Linux, whose loopback buffers grow larger. A gateway holding the body would
 * run the whole 128 MiB ahead.
 */
const IN_FLIGHT_BOUND = 32 * MiB;

let daemon: RunningDaemon;
let ui: UiServer;
let target: Server;
let credential: string;
let received = 0;
let declared: string | undefined;
const folders: string[] = [];

function temporary(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  folders.push(dir);
  return dir;
}

beforeAll(async () => {
  daemon = await startDaemon({
    home: temporary('puddle-cli-upload-home-'),
    port: 0,
    adapters: [],
    version: 'cli-test',
  });
  // The stand-in daemon endpoint reads one chunk per turn of the event loop,
  // more slowly than the client can write, and counts what reached it.
  target = createServer((req, res) => {
    declared = req.headers['content-length'];
    req.on('data', (chunk: Buffer) => {
      received += chunk.length;
      req.pause();
      setImmediate(() => req.resume());
    });
    req.on('end', () => {
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ received, path: req.url }));
    });
  });
  await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
  const assets = temporary('puddle-cli-upload-assets-');
  writeFileSync(join(assets, 'index.html'), '<!doctype html><title>puddle</title>');
  mkdirSync(join(assets, 'assets'));
  ui = await startUiServer({
    assetsDir: assets,
    identity: 'local',
    authHome: daemon.paths.home,
    authority: daemon.connection,
    port: 0,
    target: { host: '127.0.0.1', port: (target.address() as AddressInfo).port },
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
  await new Promise<void>((resolve) => (target ? target.close(() => resolve()) : resolve()));
  await daemon?.stop();
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('streams a 128 MiB upload through the gateway without buffering or capping it', async () => {
  const path = '/api/profiles/a1b2c3d4e5/history/imports';
  let sent = 0;
  let ahead = 0;
  const reply = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const request = httpRequest(
      {
        host: '127.0.0.1',
        port: ui.port,
        method: 'POST',
        path,
        headers: {
          host: `localhost:${ui.port}`,
          origin: ui.origin,
          authorization: `Bearer ${credential}`,
          'content-type': 'multipart/form-data; boundary=puddle-test-boundary',
          'content-length': String(BODY_BYTES),
        },
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (text: string) => (body += text));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
        response.on('error', reject);
      },
    );
    request.on('error', reject);
    const chunk = Buffer.alloc(CHUNK_BYTES, 0x41);
    const write = () => {
      while (sent < BODY_BYTES) {
        sent += chunk.length;
        ahead = Math.max(ahead, sent - received);
        if (!request.write(chunk)) {
          request.once('drain', write);
          return;
        }
      }
      request.end();
    };
    write();
  });
  expect(reply.status).toBe(202);
  expect(JSON.parse(reply.body)).toEqual({ received: BODY_BYTES, path });
  expect(received).toBe(BODY_BYTES);
  // The declared length reached the daemon unchanged (X2).
  expect(declared).toBe(String(BODY_BYTES));
  // A gateway that held the body would let the client run the whole body ahead.
  expect(ahead).toBeLessThan(IN_FLIGHT_BOUND);
}, 240_000);
