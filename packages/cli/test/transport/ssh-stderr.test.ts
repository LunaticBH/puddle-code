import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { writeFakeExecutable } from '../../../daemon/test/helpers/fake-executable.js';
import { SshTransport } from '../../src/lib/transport/ssh.js';
import {
  SSH_STDERR_RING_BYTES,
  StderrRing,
  sshSaidLines,
  sshSaidSuffix,
} from '../../src/lib/transport/ssh-stderr.js';
import { fakeSshBinary } from '../helpers/fake-ssh.js';

describe('StderrRing', () => {
  it('keeps everything below its capacity', () => {
    const ring = new StderrRing(16);
    ring.push('abc');
    ring.push(Buffer.from('def'));
    expect(ring.text()).toBe('abcdef');
  });

  it('keeps only the last bytes once full', () => {
    const ring = new StderrRing(8);
    ring.push('0123');
    ring.push('4567');
    ring.push('89');
    expect(ring.text()).toBe('23456789');
    ring.push('abcdefghijkl');
    expect(ring.text()).toBe('efghijkl');
  });

  it('is bounded at 64 KiB by default', () => {
    const ring = new StderrRing();
    for (let i = 0; i < 40; i += 1) ring.push(Buffer.alloc(4096, 0x61));
    ring.push('tail');
    const text = ring.text();
    expect(SSH_STDERR_RING_BYTES).toBe(64 * 1024);
    expect(text).toHaveLength(SSH_STDERR_RING_BYTES);
    expect(text.endsWith('tail')).toBe(true);
  });

  it('reports the last three lines on one line', () => {
    expect(sshSaidLines('one\r\n\r\ntwo\nthree\nfour\n')).toBe('two / three / four');
    expect(sshSaidSuffix('')).toBe('');
    expect(sshSaidSuffix('\n  \n')).toBe('');
    expect(sshSaidSuffix('Host key verification failed.\n')).toBe(
      ' (ssh said: Host key verification failed.)',
    );
  });
});

/**
 * A Windows client in askpass mode pipes scp's stderr: a child that floods it
 * must never block on a full pipe, and what it said last reaches the error.
 * Real child processes (the fake ssh and a fake scp under Node), each hidden
 * with no inherited stdio, so none can show a console window.
 */
describe('a piped scp that floods its stderr', () => {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-ssh-stderr-'));
  let ssh = '';
  let scp = '';

  beforeAll(() => {
    ssh = fakeSshBinary(join(dir, 'ssh-bin'));
    // 1 MiB of noise, far above any pipe buffer, then its real complaint.
    scp = writeFakeExecutable(
      join(dir, 'scp-bin'),
      'scp',
      [
        "const line = 'x'.repeat(1023) + '\\n';",
        'for (let i = 0; i < 1024; i += 1) process.stderr.write(line);',
        "process.stderr.write('scp: /remote/file: Permission denied\\n', () => process.exit(1));",
        '',
      ].join('\n'),
    );
    vi.stubEnv('PUDDLE_HOME', join(dir, '.puddle'));
    // The fake ssh prints an exec's command instead of running it (no sh needed).
    vi.stubEnv('FAKE_SSH_ECHO', '1');
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it('never blocks and keeps its last words in the error', async () => {
    const transport = new SshTransport('alice@devbox', {
      platform: 'win32',
      hasConsole: true,
      askpassProgram: join(dir, 'askpass-never-run'),
      sshBinary: ssh,
      scpBinary: scp,
    });
    expect(transport.childStderr).toBe('pipe');
    expect(transport.hideConsole).toBe(true);
    const failed = transport.copyTo(join(dir, 'local-file'), '/remote/file');
    await expect(failed).rejects.toMatchObject({ code: 'ssh_unreachable' });
    const error = (await failed.catch((err: unknown) => err)) as Error;
    expect(error.message).toMatch(/^scp to alice@devbox failed \(exit 1\) \(ssh said: /);
    expect(error.message).toContain('scp: /remote/file: Permission denied)');
    // The report is the last three lines, never the whole flood.
    expect(error.message.length).toBeLessThan(4096);
  }, 30_000);
});
