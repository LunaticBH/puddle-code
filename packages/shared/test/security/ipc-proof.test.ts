import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkIpcProof,
  initialisePrivateHome,
  ipcChallenge,
  ipcPath,
  ipcProof,
  proveRuntimePipe,
  rotateIpcNonce,
} from '../../src/node/security.js';
import { runtimePipeServer, type RuntimePipeBehaviour } from '../helpers/runtime-pipe-server.js';

const temporary: string[] = [];
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});
function home(): string {
  const parent = mkdtempSync(join(tmpdir(), 'puddle-ipc-proof-'));
  temporary.push(parent);
  const path = join(parent, '.puddle');
  initialisePrivateHome(path);
  return path;
}
/** A runtime id for the home; on POSIX its /tmp socket directory is removed after the test. */
function runtimeOf(home: string): string {
  const id = randomUUID();
  if (process.platform !== 'win32') temporary.push(dirname(ipcPath(home, `runtime:${id}`)));
  return id;
}

/**
 * Windows pipe names can be listed and later squatted, so a Windows client
 * believes a pipe server only once it answers a challenge with a proof keyed
 * by the home's private `ipc-key`. The helpers run anywhere.
 */
describe('IPC server proofs', () => {
  it('answers a challenge only with the home’s key, scope and that challenge', () => {
    const a = home();
    const challenge = ipcChallenge();
    expect(challenge).toMatch(/^[0-9a-f]{64}$/);
    const proof = ipcProof(a, 'host', challenge);
    expect(proof).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileSync(join(a, 'ipc-key'), 'utf8')).toMatch(/^[0-9a-f]{64}$/);
    expect(checkIpcProof(a, 'host', challenge, proof)).toBe(true);
    expect(checkIpcProof(a, 'install', challenge, proof)).toBe(false);
    expect(checkIpcProof(a, 'host', ipcChallenge(), proof)).toBe(false);
    expect(checkIpcProof(home(), 'host', challenge, proof)).toBe(false);
    expect(checkIpcProof(a, 'host', challenge, undefined)).toBe(false);
    expect(checkIpcProof(a, 'host', challenge, proof.toUpperCase())).toBe(false);
    expect(checkIpcProof(a, 'host', challenge, proof.slice(2))).toBe(false);
  });

  it('refuses a malformed or redirected key', () => {
    const a = home();
    writeFileSync(join(a, 'ipc-key'), 'not-hex');
    expect(() => ipcProof(a, 'host', ipcChallenge())).toThrow('IPC key is malformed');
    rmSync(join(a, 'ipc-key'));
    mkdirSync(join(a, 'ipc-key'));
    expect(() => ipcProof(a, 'host', ipcChallenge())).toThrow('must be a regular file');
  });

  it('replaces the nonce atomically', async () => {
    const a = home();
    writeFileSync(join(a, 'ipc-nonce'), '0'.repeat(32));
    await rotateIpcNonce(a);
    const rotated = readFileSync(join(a, 'ipc-nonce'), 'utf8');
    expect(rotated).toMatch(/^[0-9a-f]{32}$/);
    expect(rotated).not.toBe('0'.repeat(32));
    expect(readdirSync(a).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });
});

/**
 * The probe the installer uses before renaming a home's pipes (rotateIpcNonce)
 * speaks the runtime framing over the real endpoint: a named pipe on Windows,
 * a Unix socket elsewhere.
 */
describe('runtime pipe probe', () => {
  it.each<[RuntimePipeBehaviour, string]>([
    ['prove', 'proven'],
    ['wrong-proof', 'foreign'],
    ['error', 'foreign'],
    ['garbage', 'foreign'],
    ['close', 'unavailable'],
    ['silent', 'unavailable'],
  ])('reads a server that answers %s as %s', async (behaviour, expected) => {
    const a = home();
    const runtime = runtimeOf(a);
    const server = await runtimePipeServer(a, runtime, behaviour);
    try {
      expect(await proveRuntimePipe(a, runtime, 500)).toBe(expected);
      // Only the challenge frame was sent: no hello, no secret.
      const received = server.received();
      if (received.length > 0) {
        const body = JSON.parse(received.subarray(4).toString()) as Record<string, unknown>;
        expect(received.length).toBe(4 + received.readUInt32BE(0));
        expect(Object.keys(body).sort()).toEqual(['challenge', 'id', 't']);
        expect(body.t).toBe('challenge');
      }
    } finally {
      await server.close();
    }
  });

  it('reads a runtime nothing serves as absent', async () => {
    const a = home();
    expect(await proveRuntimePipe(a, runtimeOf(a), 500)).toBe('absent');
  });

  it('does not take another home’s proof', async () => {
    const a = home();
    const runtime = runtimeOf(a);
    // The server knows a's pipe name but can read only home b.
    const server = await runtimePipeServer(a, runtime, 'prove', home());
    try {
      expect(await proveRuntimePipe(a, runtime, 500)).toBe('foreign');
    } finally {
      await server.close();
    }
  });

  it('gives up at its deadline on a server that trickles a frame that never completes', async () => {
    const a = home();
    const runtime = runtimeOf(a);
    const server = await runtimePipeServer(a, runtime, 'trickle');
    try {
      const started = Date.now();
      const state = await Promise.race([
        proveRuntimePipe(a, runtime, 300),
        new Promise<string>((resolve) => setTimeout(() => resolve('still waiting'), 3000)),
      ]);
      expect(state).toBe('unavailable');
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      await server.close();
    }
  });
});
