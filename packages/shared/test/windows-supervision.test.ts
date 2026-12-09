import { closeSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import type { Server, Socket } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  supervisorReplySchema,
  supervisorRequestSchema,
  supervisorResponseSchema,
} from '../src/api/connection/supervisor-control.js';
import { ipcPath, ipcProof, listenPrivate } from '../src/node/security.js';
import {
  daemonEnvironment,
  openRotated,
  supervisorRequest,
} from '../src/node/windows-supervision.js';
import { temporaryDirs } from './helpers/temporary-dirs.js';

/**
 * The client side of the Windows supervisor pipe (stage 2 plan, S2-8) with
 * stand-in servers. ipcPath gives Unix sockets on POSIX, so this runs on
 * any OS; nothing is started.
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

const freshHome = () => dirs.make('puddle-supervision-');

/** One JSON line in, `reply(request)` out (null: no answer; 'close': close at once). */
async function serve(
  home: string,
  reply: (request: Record<string, unknown>) => object | null | 'close',
) {
  const seen: Array<Record<string, unknown>> = [];
  const server = await listenPrivate(ipcPath(home, 'supervisor'), (socket: Socket) => {
    socket.on('error', () => {});
    socket.once('data', (data: Buffer) => {
      const request = JSON.parse(data.toString()) as Record<string, unknown>;
      seen.push(request);
      const answer = reply(request);
      if (answer === 'close') socket.destroy();
      else if (answer) socket.end(JSON.stringify(answer) + '\n');
    });
  });
  servers.push(server);
  return seen;
}

const state = (home: string, request: Record<string, unknown>, proof?: string) => ({
  t: 'supervisor',
  v: 1,
  proof: proof ?? ipcProof(home, 'supervisor', request.challenge as string),
  pid: 4242,
  created_at_ms: 1_700_000_000_000,
  stopping: false,
  contained: false,
});

describe('the supervisor pipe client', () => {
  it('believes only a supervisor that proves it reads the home', async () => {
    const home = freshHome();
    expect(await supervisorRequest(home, 'status')).toEqual({ kind: 'absent' });
    const seen = await serve(home, (request) => state(home, request));
    const answer = await supervisorRequest(home, 'status');
    expect(answer).toMatchObject({ kind: 'proven', reply: { t: 'supervisor', pid: 4242 } });
    expect(seen[0]).toMatchObject({ v: 1, t: 'status' });
    expect(seen[0]).not.toHaveProperty('runtime_id');

    const other = freshHome();
    await serve(other, (request) => state(other, request, 'f'.repeat(64)));
    expect(await supervisorRequest(other, 'status')).toEqual({ kind: 'foreign' });
  });

  it('carries the runtime id and believes a proven error', async () => {
    const home = freshHome();
    const id = '11111111-2222-4333-8444-555555555555';
    const seen = await serve(home, (request) => ({
      t: 'error',
      proof: ipcProof(home, 'supervisor', request.challenge as string),
      code: 'unsupported',
    }));
    expect(await supervisorRequest(home, 'stop-runtime', { runtimeId: id })).toEqual({
      kind: 'proven',
      reply: expect.objectContaining({ t: 'error', code: 'unsupported' }),
    });
    expect(seen[0]).toMatchObject({ t: 'stop-runtime', runtime_id: id });
  });

  it('takes no answer, a closed connection or a malformed one for anything but absence', async () => {
    const silent = freshHome();
    await serve(silent, () => null);
    expect(await supervisorRequest(silent, 'status', { timeoutMs: 300 })).toEqual({
      kind: 'unavailable',
    });
    const closing = freshHome();
    await serve(closing, () => 'close');
    expect(await supervisorRequest(closing, 'status')).toEqual({ kind: 'unavailable' });
    const malformed = freshHome();
    await serve(malformed, () => ({ t: 'supervisor', proof: 'x' }));
    expect(await supervisorRequest(malformed, 'status')).toEqual({ kind: 'foreign' });
  });
});

describe('the supervisor pipe contract', () => {
  const challenge = 'a'.repeat(64);
  const id = '11111111-2222-4333-8444-555555555555';

  it('requires a runtime id for exactly the runtime verbs', () => {
    expect(supervisorRequestSchema.safeParse({ v: 1, t: 'status', challenge }).success).toBe(true);
    expect(
      supervisorRequestSchema.safeParse({ v: 1, t: 'status', challenge, runtime_id: id }).success,
    ).toBe(false);
    expect(supervisorRequestSchema.safeParse({ v: 1, t: 'start-runtime', challenge }).success).toBe(
      false,
    );
    expect(
      supervisorRequestSchema.safeParse({ v: 1, t: 'stop-runtime', challenge, runtime_id: id })
        .success,
    ).toBe(true);
    expect(supervisorRequestSchema.safeParse({ v: 2, t: 'status', challenge }).success).toBe(false);
  });

  it('bounds the runtimes list and its states', () => {
    const base = {
      t: 'supervisor',
      v: 1,
      proof: 'b'.repeat(64),
      pid: 1,
      created_at_ms: null,
      stopping: false,
      contained: true,
    };
    const runtime = { runtime_id: id, pid: 2, created_at_ms: 3, state: 'running' };
    expect(supervisorResponseSchema.safeParse({ ...base, runtimes: [runtime] }).success).toBe(true);
    expect(
      supervisorResponseSchema.safeParse({
        ...base,
        runtimes: Array.from({ length: 513 }, () => runtime),
      }).success,
    ).toBe(false);
    expect(
      supervisorResponseSchema.safeParse({ ...base, runtimes: [{ ...runtime, state: 'gone' }] })
        .success,
    ).toBe(false);
    expect(
      supervisorReplySchema.safeParse({ t: 'error', proof: 'b'.repeat(64), code: 'nope' }).success,
    ).toBe(false);
  });
});

describe('supervised process helpers', () => {
  it('drops orchestration variables and turns the current-directory search off', () => {
    const env = daemonEnvironment(
      {
        CLAUDECODE: '1',
        CLAUDE_CODE_ENTRYPOINT: 'cli',
        claude_code_child_session: '1',
        Puddle_Refresh_Id: 'x',
        PUDDLE_HOME: 'relative-home',
        KEEP: 'yes',
      },
      'C:\\homes\\one',
    );
    expect(env).not.toHaveProperty('CLAUDECODE');
    expect(env).not.toHaveProperty('CLAUDE_CODE_ENTRYPOINT');
    expect(env).not.toHaveProperty('claude_code_child_session');
    expect(env).not.toHaveProperty('Puddle_Refresh_Id');
    expect(env.PUDDLE_HOME).toBe('C:\\homes\\one');
    expect(env.KEEP).toBe('yes');
    expect(env.NoDefaultCurrentDirectoryInExePath).toBeDefined();
  });

  it('moves a large log aside when it opens it', () => {
    const dir = freshHome();
    const file = join(dir, 'supervisor.log');
    writeFileSync(file, 'x'.repeat(64));
    closeSync(openRotated(file, 32));
    expect(readFileSync(`${file}.1`, 'utf8')).toHaveLength(64);
    expect(statSync(file).size).toBe(0);
    closeSync(openRotated(file, 32));
    expect(statSync(file).size).toBe(0);
  });
});
