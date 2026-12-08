import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { showLogs } from '../../src/lib/logs.js';
import { LocalTransport } from '../../src/lib/transport/local.js';
import { lastLines, showWindowsLogs } from '../../src/lib/windows-logs.js';

/**
 * `puddle logs` on a Windows host (stage 4 plan, S4-10; from the fork's
 * windows-logs.test.ts): the files are read in process, so the reading runs
 * on every OS against a temporary home. Only the dispatch through showLogs
 * needs a real Windows transport.
 */
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function home() {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-windows-logs-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'logs'), { recursive: true });
  return dir;
}

describe('puddle logs on a Windows host, without tail or journald', () => {
  it('prints the last 256 KiB of a session log and rejects an unknown session', async () => {
    const dir = home();
    mkdirSync(join(dir, 'logs', 'abc'));
    writeFileSync(join(dir, 'logs', 'abc', 'agent.log'), 'x'.repeat(300_000) + 'END');
    let out = '';
    await showWindowsLogs(dir, { session: 'abc', write: (chunk) => (out += chunk) });
    expect(out).toHaveLength(262_144);
    expect(out.endsWith('END')).toBe(true);
    await expect(showWindowsLogs(dir, { session: 'nope', write: () => {} })).rejects.toMatchObject({
      code: 'unknown_session',
    });
  });

  it('prints the last 200 lines of the supervisor and daemon logs under a header', async () => {
    const dir = home();
    const lines = Array.from({ length: 250 }, (_, i) => `line ${i}`).join('\n') + '\n';
    writeFileSync(join(dir, 'logs', 'supervisor.log'), 'supervising\n');
    writeFileSync(join(dir, 'logs', 'puddled.out.log'), lines);
    let out = '';
    await showWindowsLogs(dir, { write: (chunk) => (out += chunk) });
    expect(out.startsWith(`==> ${join(dir, 'logs', 'supervisor.log')} <==\nsupervising\n`)).toBe(
      true,
    );
    expect(out).toContain(`\n==> ${join(dir, 'logs', 'puddled.out.log')} <==\nline 50\n`);
    expect(out).not.toContain('line 49\n');
  });

  it('continues a short tail from the copy rotated aside at 10 MiB', async () => {
    const dir = home();
    const log = join(dir, 'logs', 'puddled.out.log');
    writeFileSync(`${log}.1`, Array.from({ length: 300 }, (_, i) => `old ${i}`).join('\n') + '\n');
    writeFileSync(log, 'new 0\nnew 1\n');
    let out = '';
    await showWindowsLogs(dir, { write: (chunk) => (out += chunk) });
    // 198 lines of the rotated copy, then the two of the current file.
    expect(out).toContain(`==> ${log} <==\nold 102\n`);
    expect(out).not.toContain('old 101\n');
    expect(out.endsWith('old 299\nnew 0\nnew 1\n')).toBe(true);
    // Only the rotated copy is left until the next start creates the file.
    rmSync(log);
    out = '';
    await showWindowsLogs(dir, { write: (chunk) => (out += chunk) });
    expect(out.endsWith('old 299\n')).toBe(true);
  });

  it('says where daemon logs would be when there are none', async () => {
    const dir = home();
    let out = '';
    await showWindowsLogs(dir, { write: (chunk) => (out += chunk) });
    expect(out).toContain('no daemon logs found');
  });

  it('follows appends, and rereads a log that was rotated', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const dir = home();
      const file = join(dir, 'logs', 'puddled.out.log');
      writeFileSync(file, 'old\n');
      const abort = new AbortController();
      let out = '';
      const following = showWindowsLogs(dir, {
        follow: true,
        signal: abort.signal,
        write: (chunk) => (out += chunk),
      });
      appendFileSync(file, 'new\n');
      await vi.advanceTimersByTimeAsync(600);
      expect(out.endsWith('old\nnew\n')).toBe(true);
      writeFileSync(file, 'fresh\n'); // Shorter than before: rotated at the next spawn.
      await vi.advanceTimersByTimeAsync(600);
      expect(out.endsWith('new\nfresh\n')).toBe(true);
      abort.abort();
      await vi.advanceTimersByTimeAsync(600);
      await following;
    } finally {
      vi.useRealTimers();
    }
  });

  it('prints the lines a followed log gained just before it was rotated', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const dir = home();
      const file = join(dir, 'logs', 'puddled.out.log');
      writeFileSync(file, 'old\n');
      const abort = new AbortController();
      let out = '';
      const following = showWindowsLogs(dir, {
        follow: true,
        signal: abort.signal,
        write: (chunk) => (out += chunk),
      });
      // Between two polls: the crash lines land, then the restart rotates.
      appendFileSync(file, 'crash é\n');
      renameSync(file, `${file}.1`);
      writeFileSync(file, 'new\n');
      await vi.advanceTimersByTimeAsync(600);
      expect(out.endsWith('old\ncrash é\nnew\n')).toBe(true);
      abort.abort();
      await vi.advanceTimersByTimeAsync(600);
      await following;
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a multibyte character whole across a 64 KiB read boundary', () => {
    const dir = home();
    const file = join(dir, 'wide.log');
    // Two-byte characters from byte 2, so the boundary 64 KiB before the
    // end (byte 14469) falls inside one of them.
    const wide = 'é'.repeat(40_000);
    writeFileSync(file, `a\n${wide}\nz\n`);
    expect(statSync(file).size).toBe(80_005);
    expect(lastLines(file, statSync(file).size, 2)).toBe(`${wide}\nz\n`);
  });

  it('reads lines from the end of a large log, keeping a missing final newline missing', () => {
    const dir = home();
    const file = join(dir, 'big.log');
    writeFileSync(file, Array.from({ length: 50_000 }, (_, i) => `entry ${i}`).join('\n'));
    expect(lastLines(file, statSync(file).size, 2)).toBe('entry 49998\nentry 49999');
    expect(lastLines(file, statSync(file).size, 100_000).startsWith('entry 0\n')).toBe(true);
  });

  it.runIf(process.platform === 'win32')(
    'is what showLogs uses for this machine on Windows',
    async () => {
      const dir = home();
      const saved = process.env.PUDDLE_HOME;
      process.env.PUDDLE_HOME = dir;
      try {
        let out = '';
        await showLogs(new LocalTransport({ platform: 'win32' }), {
          write: (chunk) => (out += chunk),
        });
        expect(out).toContain('no daemon logs found');
      } finally {
        if (saved === undefined) delete process.env.PUDDLE_HOME;
        else process.env.PUDDLE_HOME = saved;
      }
    },
  );
});
