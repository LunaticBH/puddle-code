import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LifecycleLaunchContext } from '../../../src/agents/adapter.js';
import { prepareCodexLaunch } from '../../../src/agents/codex/launch.js';
import { AgentLaunchError } from '../../../src/agents/launch-error.js';
import { writeCodexFixture } from '../../helpers/agents/codex.js';
import { assertFakeExecutable, writeFakeExecutable } from '../../helpers/fake-executable.js';

const homes: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function fixture(help: string, args: string[]): LifecycleLaunchContext {
  const home = mkdtempSync(join(tmpdir(), 'puddle-codex-fallback-'));
  homes.push(home);
  if (process.platform === 'win32') {
    // The same CLI as an npm-style codex.cmd around node (writeFakeExecutable).
    writeFakeExecutable(
      home,
      'codex',
      [
        "import { writeFileSync } from 'node:fs';",
        "if (process.argv[2] === '--help') console.log(" + JSON.stringify(help) + ');',
        "else if (process.argv[2] === 'app-server') {",
        "  writeFileSync('sidecar.pid', String(process.pid));",
        "  process.stderr.write('fixture startup failure\\n');",
        '  process.exit(42);',
        '} else process.exit(99);',
      ].join('\n'),
    );
  } else {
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
  }
  // Windows: node beside the CLI, as the npm shim looks it up on PATH.
  const path = process.platform === 'win32' ? `${home};${dirname(process.execPath)}` : home;
  // Node's directory can hold a real npm-installed codex.cmd: never reach it.
  if (process.platform === 'win32') assertFakeExecutable('codex', path, home);
  return {
    account: { config_dir: home },
    opts: { sessionId: 'fixture', worktreePath: home, skipPermissions: false },
    args,
    env: { PATH: path },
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
        // The reason the owner keeps (peer agents X36).
        expect(context.reportLifecycleUnavailable).toHaveBeenCalledWith('start_failed');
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

// Windows skip, the fork viewer is a /bin/sh programme: the adapter never asks
// for one on Windows (detachedForks), and the lifecycle ignores a request there.
it.skipIf(process.platform === 'win32').each(['0.171.0', '0.158.0', 'custom'])(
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
