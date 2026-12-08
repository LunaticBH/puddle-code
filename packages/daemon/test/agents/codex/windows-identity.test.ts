import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { codex } from '../../../src/agents/codex/index.js';
import { codexAppServerSpawnOptions } from '../../../src/agents/codex/lifecycle.js';
import { foregroundStart } from '../../../src/agents/codex/lifecycle/thread-kind.js';
import { rolloutsFor } from '../../../src/agents/codex/rollout.js';
import { codexThreadIndex } from '../../../src/agents/codex/threads.js';

/**
 * Codex on Windows hosts (S3-6), run on every OS with injected platforms:
 * one directory spelt differently still names one worktree there, POSIX
 * keeps exact identity, and the app-server's spawn options are unchanged on
 * POSIX.
 */

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-codex-identity-'));
  dirs.push(dir);
  return dir;
};

const UUID = '019a0000-0000-7000-8000-000000000001';

describe('Codex thread index on Windows', () => {
  it('matches the state rows of one directory spelt differently, POSIX exactly', () => {
    const cfg = scratch();
    const db = new Database(join(cfg, 'state_5.sqlite'));
    db.exec(`create table threads (id text primary key, cwd text not null,
      created_at integer not null, rollout_path text not null, source text not null)`);
    db.prepare(`insert into threads values ('a', '\\\\?\\C:\\Users\\A\\wt', 1, '/r', 'cli')`).run();
    db.prepare(`insert into threads values ('b', 'C:\\Users\\A\\other', 2, '/r', 'cli')`).run();
    db.prepare(`insert into threads values ('c', '/home/a/wt', 3, '/r', 'cli')`).run();
    db.close();
    expect(codexThreadIndex(cfg, 'c:/users/a/wt', 'win32').threads.map((t) => t.id)).toEqual(['a']);
    expect(codexThreadIndex(cfg, 'c:/users/a/wt', 'linux').threads).toEqual([]);
    expect(codexThreadIndex(cfg, '/home/a/wt', 'linux').threads.map((t) => t.id)).toEqual(['c']);
    expect(codexThreadIndex(cfg, '/home/a/WT', 'darwin').threads).toEqual([]);
    expect(codexThreadIndex(cfg, undefined, 'win32').threads.map((t) => t.id)).toEqual([
      'c',
      'b',
      'a',
    ]);
  });
});

describe('Codex rollouts on Windows', () => {
  it('finds a rollout recorded with a verbatim, differently cased directory', async () => {
    const cfg = scratch();
    const day = join(cfg, 'sessions', '2026', '12', '06');
    mkdirSync(day, { recursive: true });
    writeFileSync(
      join(day, `rollout-2026-12-06T10-00-00-${UUID}.jsonl`),
      JSON.stringify({
        type: 'session_meta',
        payload: { id: UUID, cwd: '\\\\?\\C:\\Users\\A\\WT', timestamp: '2026-12-06T10:00:00Z' },
      }) + '\n',
    );
    expect((await rolloutsFor(cfg, 'C:/Users/a/wt', 'win32')).map((r) => r.id)).toEqual([UUID]);
    expect(await rolloutsFor(cfg, 'C:/Users/a/wt', 'linux')).toEqual([]);
  });

  it('passes over a rollout whose recorded directory is not a string, keeping the rest', async () => {
    const cfg = scratch();
    const day = join(cfg, 'sessions', '2026', '12', '06');
    mkdirSync(day, { recursive: true });
    const other = '019a0000-0000-7000-8000-000000000002';
    const third = '019a0000-0000-7000-8000-000000000003';
    // Written by another tool or torn: a number and a null where a path belongs.
    const rollout = (time: string, id: string, cwd: unknown) =>
      writeFileSync(
        join(day, `rollout-2026-12-06T${time}-${id}.jsonl`),
        JSON.stringify({ type: 'session_meta', payload: { id, cwd } }) + '\n',
      );
    rollout('09-00-00', other, 42);
    rollout('09-30-00', third, null);
    rollout('10-00-00', UUID, 'C:\\Users\\A\\WT');
    expect((await rolloutsFor(cfg, 'C:/Users/a/wt', 'win32')).map((r) => r.id)).toEqual([UUID]);
    expect(await rolloutsFor(cfg, 'C:/Users/a/wt', 'linux')).toEqual([]);
  });
});

describe('Codex foreground thread start on Windows', () => {
  const start = (cwd?: string) => ({
    id: 1,
    method: 'thread/start',
    params: cwd === undefined ? {} : { cwd },
  });

  it('accepts the worktree spelt differently on Windows only', () => {
    expect(foregroundStart(start('\\\\?\\C:\\Wt'), UUID, 'C:/wt', 'win32')).toBe(true);
    expect(foregroundStart(start('C:\\other'), UUID, 'C:/wt', 'win32')).toBe(false);
    expect(foregroundStart(start('/WT'), UUID, '/wt', 'linux')).toBe(false);
    expect(foregroundStart(start('/wt'), UUID, '/wt', 'linux')).toBe(true);
    expect(foregroundStart(start(), UUID, '/wt', 'linux')).toBe(true);
  });
});

describe('Codex app-server on POSIX', () => {
  it('keeps the spawn environment a plain spread, with no Windows options', () => {
    const context = {
      account: { config_dir: '/cfg' },
      opts: { worktreePath: '/wt', sessionId: 's', skipPermissions: false },
      env: { PATH: '/bin', CODEX_HOME: '/wrong', NoDefaultCurrentDirectoryInExePath: '1' },
    };
    for (const platform of ['linux', 'darwin'] as const) {
      expect(codexAppServerSpawnOptions(context, platform)).toEqual({
        cwd: '/wt',
        env: { ...process.env, ...context.env, CODEX_HOME: '/cfg' },
        stdio: ['ignore', 'ignore', 'pipe'],
      });
    }
  });

  it('drops Puddle’s working-directory search setting and keeps one PATH spelling on Windows', () => {
    // The daemon's own setting (agentEnv); the server runs the agent's commands.
    vi.stubEnv('NoDefaultCurrentDirectoryInExePath', 'puddle');
    const options = codexAppServerSpawnOptions(
      {
        account: { config_dir: 'C:\\cfg' },
        opts: { worktreePath: 'C:\\wt', sessionId: 's', skipPermissions: false },
        env: { Path: 'C:\\bin' },
      },
      'win32',
    );
    const keys = Object.keys(options.env!);
    expect(keys.filter((key) => key.toLowerCase() === 'path')).toHaveLength(1);
    expect(
      keys.filter((key) => key.toLowerCase() === 'nodefaultcurrentdirectoryinexepath'),
    ).toEqual([]);
    expect(options.env!['CODEX_HOME']).toBe('C:\\cfg');
  });

  it('asks for detached forks everywhere but Windows', () => {
    expect(codex.detachedForks).toBe(process.platform !== 'win32');
  });
});
