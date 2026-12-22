import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LifecycleLaunchContext } from '../../../src/agents/adapter.js';
import { prepareCodexLaunch } from '../../../src/agents/codex/launch.js';
import { AgentLaunchError } from '../../../src/agents/launch-error.js';
import { assertFakeExecutable, writeFakeExecutable } from '../../helpers/fake-executable.js';

const homes: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function fixture(version: string, args: string[]): LifecycleLaunchContext {
  const home = mkdtempSync(join(tmpdir(), 'puddle-codex-fallback-'));
  homes.push(home);
  if (process.platform === 'win32') {
    // The same CLI as an npm-style codex.cmd around node (writeFakeExecutable).
    writeFakeExecutable(
      home,
      'codex',
      [
        "import { writeFileSync } from 'node:fs';",
        "if (process.argv[2] === '--version') console.log('codex-cli ' + " +
          JSON.stringify(version) +
          ');',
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
  --version) printf 'codex-cli ${version}\\n';;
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
      const context = fixture('0.164.0', args);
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
    const context = fixture('0.159.0', ['resume', 'native-ref']);
    await expect(prepareCodexLaunch(context)).rejects.toThrow('fixture startup failure');
    expect(context.reportLifecycleUnavailable).not.toHaveBeenCalled();
    expect(context.args).toEqual(['resume', 'native-ref']);
  });

  it('refuses an unverified CLI instead of allowing a shared-daemon fallback', async () => {
    const context = fixture('unknown', []);
    await expect(prepareCodexLaunch(context)).rejects.toBeInstanceOf(AgentLaunchError);
  });
});
