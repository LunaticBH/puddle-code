import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ spawn }));

import { LocalTransport } from '../../src/lib/transport/local.js';
import { CliError } from '../../src/lib/types.js';

/** A child that prints `stdout` and exits with `code` once its stdin ends. */
function fakeChild(stdout: string, code: number) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
  });
  child.stdin.on('finish', () => {
    child.stdout.end(stdout);
    child.stderr.end();
    setImmediate(() => child.emit('close', code));
  });
  child.stdin.resume();
  return child;
}

beforeEach(() => {
  spawn.mockReset();
  spawn.mockImplementation(() => fakeChild('hello\n', 0));
});

describe('LocalTransport.exec', () => {
  it('refuses on Windows before anything is spawned, naming the command', async () => {
    const transport = new LocalTransport({ platform: 'win32' });
    const refused = transport.exec(
      '"${PUDDLE_HOME:-$HOME/.puddle}"/bin/current/bin/node --version',
      { stdin: 'input' },
    );
    await expect(refused).rejects.toBeInstanceOf(CliError);
    await expect(refused).rejects.toMatchObject({
      code: 'unsupported_platform',
      message: expect.stringContaining('`~/.puddle/bin/current/bin/node`'),
    });
    await expect(new LocalTransport({ platform: 'win32' }).exec('tail -n 20 x')).rejects.toThrow(
      'POSIX host command `tail`',
    );
    expect(spawn).not.toHaveBeenCalled();
  });

  it.each(['linux', 'darwin'] as const)(
    'runs the command through sh -c on %s, as before',
    async (platform) => {
      const result = await new LocalTransport({ platform }).exec('printf hello', { stdin: 'in' });
      expect(result).toEqual({ code: 0, stdout: 'hello\n', stderr: '' });
      expect(spawn).toHaveBeenCalledExactlyOnceWith('sh', ['-c', 'printf hello'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    },
  );

  it('defaults to the platform it runs on', async () => {
    const transport = new LocalTransport();
    if (process.platform === 'win32') {
      await expect(transport.exec('true')).rejects.toMatchObject({ code: 'unsupported_platform' });
      expect(spawn).not.toHaveBeenCalled();
    } else {
      await expect(transport.exec('true')).resolves.toMatchObject({ code: 0 });
      expect(spawn).toHaveBeenCalledOnce();
    }
  });
});
