import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { LogStore } from '../../src/logs/log-store.js';

/**
 * The legacy in-process path (peer agents X50). `PtyManager.write` tells its
 * `input` listener, the legacy owner's turn control, of human input. A
 * message of terminal reports only is not the owner typing, so it raises no
 * `input` event, while its bytes still reach the PTY unchanged. node-pty is
 * replaced and the platform injected, so nothing is spawned on any OS.
 */
const written = vi.hoisted(() => [] as string[]);

vi.mock('node-pty', () => ({
  default: {
    spawn: vi.fn(() => ({
      pid: 4242,
      resize: vi.fn(),
      kill: vi.fn(),
      write: (data: string) => written.push(data),
      onData: () => ({ dispose: () => undefined }),
      onExit: () => ({ dispose: () => undefined }),
    })),
  },
}));

const { PtyManager } = await import('../../src/pty/pty-manager.js');

const directories: string[] = [];
afterEach(() => {
  written.length = 0;
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function manager() {
  const directory = mkdtempSync(join(tmpdir(), 'puddle-report-input-'));
  directories.push(directory);
  const ptys = new PtyManager(
    new LogStore(directory, 64 * 1024),
    undefined,
    undefined,
    undefined,
    undefined,
    {
      platform: 'linux',
      rootsFile: join(directory, 'roots.json'),
    },
  );
  ptys.spawn('s', 'agent', '/bin/sh', [], { cwd: directory, record: false });
  const inputs: Array<{ stream: string; term: string }> = [];
  ptys.on('input', (event: { stream: string; term: string }) => inputs.push(event));
  return { ptys, inputs };
}

it('raises no input event for a lone focus-out report, and writes its bytes', () => {
  const { ptys, inputs } = manager();
  ptys.write('s', 'agent', '\x1b[O');
  ptys.write('s', 'agent', '\x1b[<0;11;6M');
  expect(inputs).toEqual([]);
  expect(written).toEqual(['\x1b[O', '\x1b[<0;11;6M']);
});

it('still raises it for a key, a cursor key and a report mixed with a key', () => {
  const { ptys, inputs } = manager();
  for (const data of ['x', '\x1b[A', '\x1b[Ox']) ptys.write('s', 'agent', data);
  expect(inputs).toHaveLength(3);
  expect(written).toEqual(['x', '\x1b[A', '\x1b[Ox']);
});

it('raises none for script input, as before', () => {
  const { ptys, inputs } = manager();
  ptys.write('s', 'agent', 'typed by a programme', 'script');
  expect(inputs).toEqual([]);
  expect(written).toEqual(['typed by a programme']);
});
