import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LifecycleLaunchContext } from '../../../src/agents/adapter.js';
import { prepareCodexLaunch } from '../../../src/agents/codex/launch.js';
import { AgentLaunchError } from '../../../src/agents/launch-error.js';
import { writeCodexFixture } from '../../helpers/agents/codex.js';

const homes: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function fixture(help: string, args: string[]): LifecycleLaunchContext {
  const home = mkdtempSync(join(tmpdir(), 'puddle-codex-fallback-'));
  homes.push(home);
  writeFileSync(
    join(home, 'codex'),
    `#!/bin/sh
case "$1" in
  --help) printf '%s\\n' '${help}';;
  app-server) printf '%s' "$$" > sidecar.pid; printf 'fixture startup failure\\n' >&2; exit 42;;
  *) exit 99;;
esac
`,
    { mode: 0o700 },
  );
  return {
    account: { config_dir: home },
    opts: { sessionId: 'fixture', worktreePath: home, skipPermissions: false },
    args,
    env: { PATH: home },
    signalUrl: 'http://127.0.0.1:1',
    signalNonce: 'fixture',
    reportLifecycleUnavailable: vi.fn(),
    writeInput: vi.fn(),
  };
}

describe('Codex interactive fallback lifetime', () => {
  it.each([{ args: [] }, { args: ['resume', 'native-ref', 'continue --remote work'] }])(
    'reaps the failed sidecar and keeps fallback arguments out of the shared daemon: $args',
    async ({ args }) => {
      const context = fixture('  --no-daemon  Run privately', args);
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const resource = await prepareCodexLaunch(context);
      try {
        expect(resource.args).toEqual(['--no-daemon', ...args]);
        expect(context.args).toEqual(args);
        expect(context.reportLifecycleUnavailable).toHaveBeenCalledOnce();
        expect(resource.control).toBeUndefined();
        expect(resource.sidecarPids).toBeUndefined();
        const pid = Number(readFileSync(join(context.opts.worktreePath, 'sidecar.pid'), 'utf8'));
        expect(() => process.kill(pid, 0)).toThrow();
      } finally {
        await resource.dispose();
      }
    },
  );

  it('leaves older CLIs on the existing fallback path without unsupported flags', async () => {
    const context = fixture('Usage: codex [OPTIONS]', ['resume', 'native-ref']);
    await expect(prepareCodexLaunch(context)).rejects.toThrow('fixture startup failure');
    expect(context.reportLifecycleUnavailable).not.toHaveBeenCalled();
    expect(context.args).toEqual(['resume', 'native-ref']);
  });

  it('refuses an unverified CLI instead of allowing a shared-daemon fallback', async () => {
    const context = fixture('unknown', []);
    await expect(prepareCodexLaunch(context)).rejects.toBeInstanceOf(AgentLaunchError);
  });
});

it.each(['0.171.0', '0.158.0', 'custom'])(
  'keeps the managed Codex fork viewer and turn control on %s',
  async (version) => {
    const context = fixture('unknown', []);
    const directory = context.opts.worktreePath;
    writeCodexFixture(directory, version);
    const resource = await prepareCodexLaunch({
      ...context,
      detachedFork: { directory, fresh: true, ready: vi.fn() },
    });
    try {
      expect(context.reportLifecycleUnavailable).not.toHaveBeenCalled();
      expect(resource.args).toContain('puddle-codex');
      expect(resource.control).toBeDefined();
    } finally {
      await resource.dispose();
    }
  },
);
