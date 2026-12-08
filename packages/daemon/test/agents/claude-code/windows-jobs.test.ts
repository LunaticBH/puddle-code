import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LifecycleLaunchContext } from '../../../src/agents/adapter.js';
import { AgentLaunchError } from '../../../src/agents/launch-error.js';
import type { ObservedClaudeJob } from '../../../src/agents/claude-code/jobs/store.js';
import type { WindowsProcess } from '@puddle/shared/node/platform';

/**
 * Claude background jobs on Windows hosts (stage 3, S3-4), on every OS with
 * the platform injected: a live job is refused before Claude's supervisor or
 * any Unix socket is touched, both where the daemon asks for the job's
 * runtime protocol (before launch intent) and where the owner prepares the
 * launch. A finished job resumes as an ordinary transcript. The native
 * inspection is a stand-in, so no `claude` runs.
 */

const inspection = vi.hoisted(() => ({ job: null as ObservedClaudeJob | null, daemon: vi.fn() }));
vi.mock('../../../src/agents/claude-code/jobs/store.js', async (original) => ({
  ...(await original<typeof import('../../../src/agents/claude-code/jobs/store.js')>()),
  inspectClaudeJob: vi.fn(async () => inspection.job),
}));
// lstat passes through unless a case reports another file's identity for the entry.
const metadata = vi.hoisted(() => ({ swapped: false }));
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>();
  const lstat = (async (...args: Parameters<typeof actual.lstat>) => {
    const stats = await actual.lstat(...args);
    // Another file's id: bigint stats keep every bit of an NTFS file id.
    if (metadata.swapped)
      Object.assign(stats, {
        ino: typeof stats.ino === 'bigint' ? stats.ino + 1n : stats.ino + 1,
      });
    return stats;
  }) as typeof actual.lstat;
  return { ...actual, default: { ...actual, lstat }, lstat };
});
vi.mock('../../../src/agents/claude-code/jobs/control.js', async (original) => ({
  ...(await original<typeof import('../../../src/agents/claude-code/jobs/control.js')>()),
  inspectClaudeDaemon: inspection.daemon,
}));

const { claudeJobRuntimeProtocol, prepareClaudeJob } =
  await import('../../../src/agents/claude-code/jobs/launch.js');
const { claudeJobs } = await import('../../../src/agents/claude-code/jobs/store.js');

const ref = '12345678-1111-4111-8111-111111111111';
const job = (state: string, pid: number | null): ObservedClaudeJob => ({
  id: '12345678',
  ref,
  launchRef: ref,
  parentRef: null,
  cwd: '/synthetic/work',
  createdAt: '2026-11-06T00:00:00.000Z',
  updatedAt: '2026-11-06T00:01:00.000Z',
  title: null,
  state,
  backend: 'daemon',
  pid,
  startedAt: 0,
});
const context = {
  account: { config_dir: '/synthetic/config' },
  resumeRef: ref,
  env: {},
  opts: { worktreePath: '/synthetic/work', sessionId: ref, skipPermissions: false },
} as unknown as LifecycleLaunchContext;

beforeEach(() => {
  metadata.swapped = false;
  inspection.job = null;
  inspection.daemon.mockReset();
  inspection.daemon.mockRejectedValue(new Error('the supervisor must not be asked'));
});

describe('Claude background jobs on a Windows host', () => {
  it('refuses a live job before asking its supervisor', async () => {
    for (const live of [
      job('working', process.pid),
      job('blocked', null),
      job('done', process.pid),
    ]) {
      inspection.job = live;
      const refusal = prepareClaudeJob(context, 'win32');
      await expect(refusal).rejects.toThrow(AgentLaunchError);
      await expect(refusal).rejects.toThrow(
        'Claude background jobs are not supported on Windows hosts yet',
      );
      // The daemon's check reaches the caller as the existing spawn_failed error.
      await expect(
        claudeJobRuntimeProtocol('/synthetic/config', ref, 'win32'),
      ).rejects.toMatchObject({
        status: 500,
        code: 'spawn_failed',
        message: 'Claude background jobs are not supported on Windows hosts yet',
      });
    }
    expect(inspection.daemon).not.toHaveBeenCalled();
  });

  it('resumes a finished job, or a conversation with no job, as a transcript', async () => {
    for (const finished of [null, job('done', null), job('stopped', null), job('failed', null)]) {
      inspection.job = finished;
      await expect(prepareClaudeJob(context, 'win32')).resolves.toBeNull();
      await expect(claudeJobRuntimeProtocol('/synthetic/config', ref, 'win32')).resolves.toBeNull();
    }
    expect(inspection.daemon).not.toHaveBeenCalled();
  });

  it('tells a finished job’s pid from a later process holding it', async () => {
    const startedAt = Date.parse('2026-11-06T00:00:00.000Z');
    const holder = (createdAtMs: number | null): WindowsProcess => ({
      pid: 4242,
      ppid: 1,
      name: 'node.exe',
      command: 'node',
      commandLine: null,
      createdAtMs,
    });
    const table = (processes: WindowsProcess[]) => vi.fn(async () => processes);
    const both = (source: ReturnType<typeof table>) => [
      prepareClaudeJob(context, 'win32', source),
      claudeJobRuntimeProtocol('/synthetic/config', ref, 'win32', source),
    ];
    const finishedAt = (pid: number | null) => ({ ...job('done', pid), startedAt });

    // The pid is now an unrelated process created after the job started: it resumes.
    inspection.job = finishedAt(4242);
    for (const result of both(table([holder(startedAt + 60_000)])))
      await expect(result).resolves.toBeNull();
    // No process holds it any more.
    for (const result of both(table([]))) await expect(result).resolves.toBeNull();
    // Still the job's own process, or nothing tells: refused as live.
    for (const processes of [
      [holder(startedAt - 5)],
      [holder(startedAt + 2_000)],
      [holder(null)],
    ]) {
      for (const result of both(table(processes)))
        await expect(result).rejects.toThrow('not supported on Windows hosts yet');
    }
    const failing = vi.fn(async () => {
      throw new Error('table unavailable');
    });
    for (const result of both(failing))
      await expect(result).rejects.toThrow('not supported on Windows hosts yet');
    // A start time that is not Unix milliseconds proves nothing about the holder.
    inspection.job = { ...job('done', 4242), startedAt: 1_700_000_000 };
    for (const result of both(table([holder(startedAt + 60_000)])))
      await expect(result).rejects.toThrow('not supported on Windows hosts yet');
    // A live state is refused whatever the pid shows, without reading the table.
    const unread = table([]);
    inspection.job = { ...job('working', 4242), startedAt };
    for (const result of both(unread))
      await expect(result).rejects.toThrow('not supported on Windows hosts yet');
    expect(unread).not.toHaveBeenCalled();
    expect(inspection.daemon).not.toHaveBeenCalled();
  });

  it('keeps the POSIX runtime protocol requirement unchanged', async () => {
    for (const platform of ['linux', 'darwin'] as const) {
      inspection.job = job('working', process.pid);
      await expect(claudeJobRuntimeProtocol('/c', ref, platform)).resolves.toEqual({
        major: 1,
        minor: 1,
      });
      inspection.job = job('done', 4_000_000);
      await expect(claudeJobRuntimeProtocol('/c', ref, platform)).resolves.toEqual({
        major: 1,
        minor: 1,
      });
      inspection.job = job('done', null);
      await expect(claudeJobRuntimeProtocol('/c', ref, platform)).resolves.toBeNull();
    }
  });
});

describe('Claude job metadata read on a Windows host', () => {
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  });

  it('reads an ordinary state file through the link check', async () => {
    const root = mkdtempSync(join(tmpdir(), 'puddle-claude-win-jobs-'));
    homes.push(root);
    const path = join(root, 'jobs', '12345678');
    mkdirSync(path, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(path, 'state.json'),
      JSON.stringify({
        sessionId: ref,
        cwd: process.platform === 'win32' ? 'C:\\work' : '/work',
        createdAt: '2026-11-06T00:00:00.000Z',
        updatedAt: '2026-11-06T00:01:00.000Z',
        state: 'done',
        backend: 'daemon',
      }),
    );
    for (const platform of ['win32', 'linux'] as const) {
      expect(await claudeJobs(root, platform)).toMatchObject([{ id: '12345678', ref }]);
    }
  });

  function jobHome(): { root: string; directory: string; record: string } {
    const root = mkdtempSync(join(tmpdir(), 'puddle-claude-win-jobs-'));
    homes.push(root);
    const directory = join(root, 'jobs', '12345678');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    return {
      root,
      directory,
      record: JSON.stringify({
        sessionId: ref,
        cwd: process.platform === 'win32' ? 'C:\\work' : '/work',
        createdAt: '2026-11-06T00:00:00.000Z',
        updatedAt: '2026-11-06T00:01:00.000Z',
        state: 'done',
        backend: 'daemon',
      }),
    };
  }

  it('refuses a state file linked to a real, valid record', async () => {
    const { root, directory, record } = jobHome();
    const target = join(root, 'elsewhere.json');
    writeFileSync(target, record);
    symlinkSync(target, join(directory, 'state.json'), 'file');
    // open() would follow this link: the lstat check refuses it on Windows,
    // and O_NOFOLLOW where the host has it.
    await expect(claudeJobs(root, 'win32')).rejects.toThrow(/unavailable/);
    if (process.platform !== 'win32') await expect(claudeJobs(root)).rejects.toThrow();
  });

  it('refuses a state file swapped between its link check and its open', async () => {
    const { root, directory, record } = jobHome();
    writeFileSync(join(directory, 'state.json'), record);
    metadata.swapped = true;
    await expect(claudeJobs(root, 'win32')).rejects.toThrow(/unavailable/);
    metadata.swapped = false;
    expect(await claudeJobs(root, 'win32')).toMatchObject([{ id: '12345678', ref }]);
  });
});
