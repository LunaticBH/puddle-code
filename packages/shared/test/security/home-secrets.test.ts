import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The home's IPC key and nonce when a write fails (a full disk), or when an
 * earlier creator died before writing. Flushes fail on demand, so this runs
 * on any OS.
 */
const failing = vi.hoisted(() => ({ fsyncs: 0 }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    fsyncSync: (fd: number) => {
      if (failing.fsyncs > 0) {
        failing.fsyncs--;
        throw Object.assign(new Error('ENOSPC: no space left on device, fsync'), {
          code: 'ENOSPC',
        });
      }
      actual.fsyncSync(fd);
    },
  };
});
const { ipcChallenge, ipcProof, rotateIpcNonce } = await import('../../src/node/security.js');

const temporary: string[] = [];
afterEach(() => {
  failing.fsyncs = 0;
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});
/** A folder standing in for the home: the secrets need nothing else from it. */
function home(): string {
  const path = mkdtempSync(join(tmpdir(), 'puddle-home-secrets-'));
  temporary.push(path);
  return path;
}
const temporaries = (path: string) => readdirSync(path).filter((name) => name.endsWith('.tmp'));

describe('Home IPC secrets', () => {
  it('leaves no key behind when its first write fails, so the next process creates one', () => {
    const a = home();
    failing.fsyncs = 1;
    expect(() => ipcProof(a, 'host', ipcChallenge())).toThrow('ENOSPC');
    expect(readdirSync(a)).toEqual([]);
    const proof = ipcProof(a, 'host', 'c'.repeat(64));
    expect(readFileSync(join(a, 'ipc-key'), 'utf8')).toMatch(/^[0-9a-f]{64}$/);
    expect(ipcProof(a, 'host', 'c'.repeat(64))).toBe(proof);
    expect(temporaries(a)).toEqual([]);
  });

  it('says what to do with an empty key an interrupted creator left', () => {
    const a = home();
    writeFileSync(join(a, 'ipc-key'), '');
    expect(() => ipcProof(a, 'host', ipcChallenge())).toThrow(
      'IPC key is malformed (empty), so no Puddle can be using it: delete it',
    );
  });

  it('keeps the nonce and leaves no temporary file when a rotation cannot write', async () => {
    const a = home();
    writeFileSync(join(a, 'ipc-nonce'), '0'.repeat(32));
    failing.fsyncs = 1;
    await expect(rotateIpcNonce(a)).rejects.toThrow('ENOSPC');
    expect(readFileSync(join(a, 'ipc-nonce'), 'utf8')).toBe('0'.repeat(32));
    expect(temporaries(a)).toEqual([]);
  });
});
