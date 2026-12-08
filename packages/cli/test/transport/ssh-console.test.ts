import { EventEmitter } from 'node:events';
import { basename } from 'node:path';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Records every ssh/scp spawn; each fake child exits 0 straight away.
const calls = vi.hoisted(() => [] as { file: string; options: Record<string, unknown> }[]);
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: (file: string, _args: string[], options: Record<string, unknown>) => {
      calls.push({ file, options });
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        pid: 4242,
        kill: () => true,
      });
      setImmediate(() => {
        child.stdout.end();
        child.stderr.end();
        child.emit('exit', 0, null);
        child.emit('close', 0, null);
      });
      return child;
    },
  };
});

const { SshTransport } = await import('../../src/lib/transport/ssh.js');

/**
 * The programme each child ran. A Windows test machine resolves `ssh` and
 * `scp` through PATH to their absolute `.exe` paths (`spawnClient`).
 */
const programs = () => calls.map((call) => basename(call.file).replace(/\.exe$/i, ''));

/** Every ssh/scp entry point, driven far enough to spawn its child. */
async function spawnAll(transport: InstanceType<typeof SshTransport>) {
  await transport.open();
  await transport.exec('true');
  await transport.runAttached('true').result;
  // The fake child's close ends the channel; its abort is expected.
  transport.openChannel('true').on('error', () => {});
  await new Promise((resolve) => setImmediate(resolve));
  await transport.copyTo('/local/file', '/remote/file');
}

describe('ssh console visibility', () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it('hides every ssh and scp console for a graphical embedder with askpass', async () => {
    const transport = new SshTransport('host.example', {
      platform: 'win32',
      askpassProgram: 'C:\\puddle\\askpass.exe',
    });
    expect(transport.hideConsole).toBe(true);
    await spawnAll(transport);
    expect(programs()).toEqual(['ssh', 'ssh', 'ssh', 'ssh', 'ssh', 'scp']);
    for (const call of calls) expect(call.options.windowsHide).toBe(true);
    // askpass, not a console, carries the prompts.
    expect(calls[0]!.options.stdio).toBe('ignore');
    expect(calls[0]!.options.env).toMatchObject({ SSH_ASKPASS_REQUIRE: 'force' });
  });

  it("keeps the terminal CLI's ssh on its own console, where prompts are typed", async () => {
    // The terminal CLI has a console; whether this test worker has one varies.
    const transport = new SshTransport('host.example', { platform: 'win32', hasConsole: true });
    expect(transport.hideConsole).toBe(false);
    await spawnAll(transport);
    expect(calls).toHaveLength(6);
    for (const call of calls) expect(call.options.windowsHide).toBe(false);
    expect(calls[0]!.options.stdio).toBe('inherit');
    expect(calls[0]!.options.env).toBeUndefined();
  });
});
