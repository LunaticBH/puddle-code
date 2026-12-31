import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { system32Path } from '@puddle/shared/node/platform';
import type { LifecycleLaunchContext } from '../../../src/agents/adapter.js';
import { AgentLaunchError } from '../../../src/agents/launch-error.js';
import { prepareOpenCodeInteractive } from '../../../src/agents/opencode/control.js';
import { prepareOpenCodeHeadless } from '../../../src/agents/opencode/headless.js';
import { assertFakeExecutable, writeFakeExecutable } from '../../helpers/fake-executable.js';

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

/** The POSIX fixture's behaviour as an ES module, for Windows. */
function windowsFake(version: string): string {
  return `const args = process.argv.slice(2);
const version = ${JSON.stringify(version)};
if (args[0] === '--version') { process.stdout.write(version + '\\n'); process.exit(0); }
if (args[0] !== 'run') process.exit(98);
if (version === '2.0.0') { if (args[1] !== '--standalone') process.exit(97); }
else if (args[1] === '--standalone') process.exit(96);
for await (const chunk of process.stdin) void chunk;
process.stdout.write(
  '{"type":"text","sessionID":"ses_fixture","part":{"text":"answer"}}\\n' +
    '{"type":"step_finish","sessionID":"ses_fixture","part":{"reason":"stop"}}\\n',
);
`;
}

function fixture(version: string): LifecycleLaunchContext {
  const home = mkdtempSync(join(tmpdir(), 'puddle-opencode-lifetime-'));
  homes.push(home);
  // Windows: the same fake as an npm cmd-shim around Node (a POSIX script
  // cannot start there), on a PATH of the fake's directory, Node's and
  // System32 only, so no installed OpenCode can be reached.
  const path =
    process.platform === 'win32'
      ? [home, dirname(process.execPath), dirname(system32Path('cmd.exe'))].join(';')
      : home;
  if (process.platform === 'win32') {
    writeFakeExecutable(home, 'opencode', windowsFake(version));
    assertFakeExecutable('opencode', path, home);
  } else
    writeFileSync(
      join(home, 'opencode'),
      `#!/bin/sh
if [ "$1" = '--version' ]; then printf '${version}\\n'; exit 0; fi
if [ "$1" != 'run' ]; then exit 98; fi
if [ '${version}' = '2.0.0' ]; then
  if [ "$2" != '--standalone' ]; then exit 97; fi
else
  if [ "$2" = '--standalone' ]; then exit 96; fi
fi
/bin/cat > /dev/null
printf '%s\\n' '{"type":"text","sessionID":"ses_fixture","part":{"text":"answer"}}' '{"type":"step_finish","sessionID":"ses_fixture","part":{"reason":"stop"}}'
`,
      { mode: 0o700 },
    );
  return {
    account: { config_dir: home },
    opts: { sessionId: 'fixture', worktreePath: home, skipPermissions: false },
    args: ['--session', 'ses_fixture', '--prompt', 'continue --server work'],
    env: { PATH: path },
    signalUrl: 'http://127.0.0.1:1',
    signalNonce: 'fixture',
    reportLifecycleUnavailable: vi.fn(),
    bindConversation: vi.fn(),
    writeInput: vi.fn(),
  };
}

/** Replaces the fake: upstream's POSIX script, or the same behaviour as a module on Windows. */
function replaceFake(context: LifecycleLaunchContext, posix: string, windows: string): void {
  const home = context.opts.worktreePath;
  if (process.platform === 'win32') writeFakeExecutable(home, 'opencode', windows);
  else writeFileSync(join(home, 'opencode'), posix);
}

describe('OpenCode server lifetime', () => {
  it.each(['1.18.9', '2.0.0', '2.2.4', '2.2.5', '3.0.0'])(
    'keeps %s interactive launches private',
    async (version) => {
      const context = fixture(version);
      const resource = await prepareOpenCodeInteractive(context);
      try {
        expect(resource.args).toEqual([
          ...(!version.startsWith('1.') ? ['--standalone'] : []),
          ...context.args,
        ]);
        expect(context.reportLifecycleUnavailable).not.toHaveBeenCalled();
        expect(resource.control?.ready).toBe(false);
      } finally {
        await resource.dispose();
      }
    },
  );

  it('preserves standalone mode when interactive control cannot be prepared', async () => {
    const context = fixture('2.0.0');
    delete context.writeInput;
    const resource = await prepareOpenCodeInteractive(context);
    expect(resource.args).toEqual(['--standalone', ...context.args]);
    expect(resource).not.toHaveProperty('control');
    expect(context.reportLifecycleUnavailable).toHaveBeenCalledOnce();
    await resource.dispose();
  });

  it.each(['1.18.9', '2.0.0'])(
    'uses the correct private-server mode for %s headless turns',
    async (version) => {
      const context = fixture(version);
      const resource = await prepareOpenCodeHeadless(context);
      const child = spawn(resource.binary!, resource.args, {
        cwd: context.opts.worktreePath,
        // The owner merges the resource's env last (the Windows headless token).
        env: { ...process.env, ...context.env, ...resource.env },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      const closed = once(child, 'close');
      try {
        await vi.waitFor(() => expect(resource.control!.ready).toBe(true));
        await expect(resource.control!.ask('hello', new AbortController().signal)).resolves.toBe(
          'answer',
        );
        expect(context.bindConversation).toHaveBeenCalledWith('ses_fixture');
      } finally {
        await resource.dispose();
        await closed;
      }
    },
  );

  it('rechecks private server selection when the launch executable changes', async () => {
    const context = fixture('1.18.9');
    const first = await prepareOpenCodeInteractive(context);
    expect(first.args).not.toContain('--standalone');
    await first.dispose();
    replaceFake(context, '#!/bin/sh\necho 2.0.0\n', "process.stdout.write('2.0.0\\n');\n");
    const next = await prepareOpenCodeInteractive(context);
    expect(next.args[0]).toBe('--standalone');
    await next.dispose();
  });

  it('uses an advertised standalone flag when the build has no release banner', async () => {
    const context = fixture('custom');
    replaceFake(
      context,
      `#!/bin/sh
[ "$1" = "--help" ] || exit 1
echo '  --standalone  private server'
`,
      `if (process.argv[2] !== '--help') process.exit(1);
process.stdout.write('  --standalone  private server\\n');
`,
    );
    const resource = await prepareOpenCodeInteractive(context);
    expect(resource.args[0]).toBe('--standalone');
    await resource.dispose();
  });

  it('refuses an unverified version rather than attaching to an unknown server lifetime', async () => {
    const context = fixture('unknown');
    await expect(prepareOpenCodeInteractive(context)).rejects.toBeInstanceOf(AgentLaunchError);
    await expect(prepareOpenCodeHeadless(context)).rejects.toBeInstanceOf(AgentLaunchError);
  });
});
