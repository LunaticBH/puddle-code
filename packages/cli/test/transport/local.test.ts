import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn,
}));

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

  it('names the purpose a caller gives instead of the first word', async () => {
    await expect(
      new LocalTransport({ platform: 'win32' }).exec('if [ -e x ]; then exit 0; fi', {
        purpose: 'read the installed daemon version',
      }),
    ).rejects.toMatchObject({
      code: 'unsupported_platform',
      message:
        'this machine runs Windows, where Puddle cannot yet read the installed daemon version: ' +
        'that step is a POSIX shell command',
    });
    expect(spawn).not.toHaveBeenCalled();
  });

  it.each([
    'if [ -e x ]; then exit 0; else exit 3; fi',
    "printf '%s\\n' 1 > pid",
    "script=$(gzip -dc) && printf '%s\\n' \"$script\" | sh -s -- 'a'",
    'PUDDLE_PURGE=0 sh -s',
    '[ -e x ]',
    'command -v gzip >/dev/null',
  ])('never names shell syntax as the command without a purpose: %s', async (command) => {
    const refused = new LocalTransport({ platform: 'win32' }).exec(command);
    await expect(refused).rejects.toMatchObject({
      code: 'unsupported_platform',
      message: "this machine runs Windows, which cannot run Puddle's POSIX host commands",
    });
    expect(spawn).not.toHaveBeenCalled();
  });

  // S4-1 refused this read by its purpose. Since S4-9 a Windows machine reads
  // its selectors natively instead, and still never through a shell.
  it('reads the installed version natively, never through a shell', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { installedVersion } = await import('../../src/lib/installation/bootstrap.js');
    const home = mkdtempSync(join(tmpdir(), 'puddle-local-read-'));
    const saved = process.env.PUDDLE_HOME;
    process.env.PUDDLE_HOME = home;
    try {
      for (const component of ['daemon', 'runtime'] as const)
        await expect(
          installedVersion(new LocalTransport({ platform: 'win32' }), component),
        ).resolves.toBeNull();
    } finally {
      if (saved === undefined) delete process.env.PUDDLE_HOME;
      else process.env.PUDDLE_HOME = saved;
      rmSync(home, { recursive: true, force: true });
    }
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
