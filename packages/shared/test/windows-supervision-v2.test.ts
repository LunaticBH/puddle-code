import type { Server, Socket } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SUPERVISOR_V2_VERBS,
  SUPERVISOR_VERBS,
  supervisorRequestSchema,
  supervisorRequestV2Schema,
  supervisorResponseSchema,
  supervisorResponseV2Schema,
  supervisorServiceSchema,
} from '../src/api/connection/supervisor-control.js';
import { ipcPath, ipcProof, listenPrivate } from '../src/node/security.js';
import {
  connectorSupervisedMarker,
  supervisorRequest,
  supervisorServiceRequest,
  windowsHomeProblem,
} from '../src/node/windows-supervision.js';
import { temporaryDirs } from './helpers/temporary-dirs.js';

/**
 * Private supervisor contract version 2 (stage 4 plan, S4-7): the daemon
 * and connector verbs, the strict `daemon` and `connector` answer fields,
 * and version 1 kept apart. ipcPath gives Unix sockets on POSIX, so this
 * runs on every OS; nothing is started.
 */
const servers: Server[] = [];
// The supervisor and connector pipes are sockets in /tmp on POSIX.
const dirs = temporaryDirs({ ipcScopes: ['supervisor', 'remote'] });
afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  dirs.removeAll();
});

const freshHome = () => dirs.make('puddle-supervision-v2-');
const challenge = 'a'.repeat(64);
const id = '11111111-2222-4333-8444-555555555555';
const service = { state: 'running', pid: 7, created_at_ms: 8, restarts: 0, given_up: false };
const v1 = {
  t: 'supervisor',
  v: 1,
  proof: 'b'.repeat(64),
  pid: 1,
  created_at_ms: null,
  stopping: false,
  contained: false,
};
const v2 = { ...v1, v: 2, daemon: service, connector: { ...service, state: 'stopped', pid: null } };

async function serve(home: string, reply: (request: Record<string, unknown>) => object) {
  const seen: Array<Record<string, unknown>> = [];
  servers.push(
    await listenPrivate(ipcPath(home, 'supervisor'), (socket: Socket) => {
      socket.on('error', () => {});
      socket.once('data', (data: Buffer) => {
        const request = JSON.parse(data.toString()) as Record<string, unknown>;
        seen.push(request);
        socket.end(JSON.stringify(reply(request)) + '\n');
      });
    }),
  );
  return seen;
}

const proof = (home: string, request: Record<string, unknown>) =>
  ipcProof(home, 'supervisor', request.challenge as string);

describe('supervisor contract version 2', () => {
  it('adds the daemon and connector verbs to version 2 only', () => {
    expect(SUPERVISOR_V2_VERBS).toEqual([
      ...SUPERVISOR_VERBS,
      'daemon',
      'start-daemon',
      'stop-daemon',
      'start-connector',
      'stop-connector',
    ]);
    for (const t of [
      'daemon',
      'start-daemon',
      'stop-daemon',
      'start-connector',
      'stop-connector',
    ]) {
      expect(supervisorRequestV2Schema.safeParse({ v: 2, t, challenge }).success).toBe(true);
      expect(supervisorRequestSchema.safeParse({ v: 1, t, challenge }).success).toBe(false);
      expect(supervisorRequestV2Schema.safeParse({ v: 1, t, challenge }).success).toBe(false);
      expect(
        supervisorRequestV2Schema.safeParse({ v: 2, t, challenge, runtime_id: id }).success,
      ).toBe(false);
    }
    expect(
      supervisorRequestV2Schema.safeParse({ v: 2, t: 'start-runtime', challenge, runtime_id: id })
        .success,
    ).toBe(true);
    expect(
      supervisorRequestV2Schema.safeParse({ v: 2, t: 'start-runtime', challenge }).success,
    ).toBe(false);
    expect(
      supervisorRequestV2Schema.safeParse({ v: 2, t: 'status', challenge, extra: 1 }).success,
    ).toBe(false);
  });

  it('requires both services in a version 2 answer, strictly', () => {
    expect(supervisorResponseV2Schema.safeParse(v2).success).toBe(true);
    expect(supervisorResponseV2Schema.safeParse({ ...v2, v: 1 }).success).toBe(false);
    const { daemon: _daemon, ...withoutDaemon } = v2;
    expect(supervisorResponseV2Schema.safeParse(withoutDaemon).success).toBe(false);
    expect(supervisorResponseV2Schema.safeParse({ ...v2, extra: true }).success).toBe(false);
    expect(
      supervisorResponseV2Schema.safeParse({ ...v2, daemon: { ...service, exit: 1 } }).success,
    ).toBe(false);
    // Version 1 keeps its own shape: neither field is allowed there.
    expect(supervisorResponseSchema.safeParse(v1).success).toBe(true);
    expect(supervisorResponseSchema.safeParse({ ...v1, daemon: service }).success).toBe(false);
  });

  it('bounds the service states and counters', () => {
    for (const state of ['stopped', 'starting', 'running', 'stopping', 'restarting']) {
      expect(supervisorServiceSchema.safeParse({ ...service, state }).success).toBe(true);
    }
    expect(supervisorServiceSchema.safeParse({ ...service, state: 'gone' }).success).toBe(false);
    expect(supervisorServiceSchema.safeParse({ ...service, restarts: -1 }).success).toBe(false);
    expect(supervisorServiceSchema.safeParse({ ...service, pid: 0 }).success).toBe(false);
    expect(supervisorServiceSchema.safeParse({ ...service, given_up: 'no' }).success).toBe(false);
  });
});

describe('the version 2 client', () => {
  it('asks in version 2 and believes a proven version 2 answer', async () => {
    const home = freshHome();
    const seen = await serve(home, (request) => ({ ...v2, proof: proof(home, request) }));
    const answer = await supervisorServiceRequest(home, 'start-daemon');
    expect(answer).toMatchObject({
      kind: 'proven',
      reply: { v: 2, daemon: { state: 'running', pid: 7 }, connector: { state: 'stopped' } },
    });
    expect(seen[0]).toMatchObject({ v: 2, t: 'start-daemon' });
    expect(seen[0]).not.toHaveProperty('runtime_id');
  });

  it('takes a version 1 answer to a version 2 request for a foreign one', async () => {
    const home = freshHome();
    await serve(home, (request) => ({ ...v1, proof: proof(home, request) }));
    expect(await supervisorServiceRequest(home, 'daemon')).toEqual({ kind: 'foreign' });
  });

  it('believes a version 1 supervisor’s proven refusal', async () => {
    const home = freshHome();
    await serve(home, (request) => ({
      t: 'error',
      proof: proof(home, request),
      code: 'unsupported',
    }));
    expect(await supervisorServiceRequest(home, 'stop-connector')).toEqual({
      kind: 'proven',
      reply: expect.objectContaining({ t: 'error', code: 'unsupported' }),
    });
  });

  it('keeps version 1 requests and answers as they were', async () => {
    const home = freshHome();
    const seen = await serve(home, (request) =>
      request.v === 2
        ? { ...v2, proof: proof(home, request) }
        : { ...v1, proof: proof(home, request) },
    );
    expect(await supervisorRequest(home, 'status')).toMatchObject({
      kind: 'proven',
      reply: { v: 1 },
    });
    expect(seen[0]).toMatchObject({ v: 1, t: 'status' });
    // A version 1 request is not answered with version 2's fields.
    const other = freshHome();
    await serve(other, (request) => ({ ...v2, proof: proof(other, request) }));
    expect(await supervisorRequest(other, 'status')).toEqual({ kind: 'foreign' });
  });

  it('refuses an unproven version 2 answer', async () => {
    const home = freshHome();
    await serve(home, () => ({ ...v2, proof: 'f'.repeat(64) }));
    expect(await supervisorServiceRequest(home, 'daemon')).toEqual({ kind: 'foreign' });
  });
});

describe('Windows home rules', () => {
  it('names the connector-supervised marker inside the home', () => {
    expect(connectorSupervisedMarker(join('h', 'home'))).toBe(
      join('h', 'home', 'remote', 'supervised'),
    );
  });

  it('accepts absolute drive paths only', () => {
    for (const home of ['C:\\Users\\a\\.puddle', 'd:/puddle', 'Z:\\']) {
      expect(windowsHomeProblem(home)).toBeUndefined();
    }
    for (const home of [
      '.puddle',
      'puddle\\home',
      '\\puddle',
      'C:puddle',
      '\\\\.\\C:\\puddle',
      '\\\\?\\C:\\puddle',
      '\\\\server\\share\\puddle',
      '//server/share',
      '/home/a/.puddle',
      '',
    ]) {
      expect(windowsHomeProblem(home), home).toMatch(/absolute drive path/);
    }
    expect(windowsHomeProblem('C:\\pud\ndle')).toMatch(/control characters/);
  });
});
