import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LifecycleLaunchContext } from '../../../src/agents/adapter.js';
import { AgentLaunchError } from '../../../src/agents/launch-error.js';
import type { ObservedClaudeJob } from '../../../src/agents/claude-code/jobs/store.js';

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
});
