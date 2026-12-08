import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { isPidAlive } from '@puddle/shared/node/platform';
import { afterEach, describe, expect, it } from 'vitest';
import { agentEnv, agentSpawnSpec, execAgent } from '../../src/agents/agent-process.js';
import { writeFakeExecutable } from '../helpers/fake-executable.js';

const windows = process.platform === 'win32';
const directories: string[] = [];
const grandchildren: number[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  directories.push(dir);
  return dir;
}

afterEach(() => {
  for (const pid of grandchildren.splice(0)) {
    try {
      process.kill(pid);
    } catch {
      // Already ended, as the probe's stop should have left it.
    }
  }
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * A fake CLI whose launcher is a batch file that is not npm-shaped (its `set`
 * line is in no shim template, so resolveSpawn does not unwrap it), so it runs
 * as `cmd.exe /d /s /c` and the Node process it starts is a grandchild of the
 * probe. The grandchild records its pid in the file its first argument names
 * and never exits, even once the probe's pipe closes; with `flood` it first
 * writes more than a 64 KiB maxBuffer.
 */
const TREE_SOURCE = `
import { writeFileSync } from 'node:fs';
const [pidFile, mode] = process.argv.slice(2);
writeFileSync(pidFile, String(process.pid));
process.stdout.on('error', () => {}); // outlive the probe's closed pipe
if (mode === 'flood') process.stdout.write('x'.repeat(256 * 1024));
setInterval(() => {}, 1e6);
`;

function writeTreeCli(dir: string): void {
  writeFileSync(join(dir, 'tree.mjs'), TREE_SOURCE);
  writeFileSync(
    join(dir, 'puddle-tree-cli.cmd'),
    `@echo off\r\nset PUDDLE_TREE_CLI=1\r\n"${process.execPath}" "%~dp0tree.mjs" %*\r\n`,
  );
}

async function until(condition: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition not met');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** The launcher npm's cmd-shim writes, in the form `resolveSpawn` unwraps. */
const NPM_SHIM = [
  '@ECHO off',
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0',
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ') ELSE (',
  '  SET "_prog=node"',
  '  SET PATHEXT=%PATHEXT:;.JS;=;%',
  ')',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\agent.mjs" %*',
  '',
].join('\r\n');

describe('agent process spawning', () => {
  it('passes the name and options through untouched on POSIX', () => {
    const options = { env: { PATH: '/nowhere' }, timeout: 5 };
    const spec = agentSpawnSpec('claude', ['auth', 'status'], options, 'linux');
    expect(spec).toEqual({ file: 'claude', args: ['auth', 'status'], options });
    expect(spec.options).toBe(options);
  });

  it('refuses a Windows name that is not on PATH instead of searching the cwd', () => {
    expect(() => agentSpawnSpec('puddle-absent-agent', [], { env: { PATH: '' } }, 'win32')).toThrow(
      expect.objectContaining({ code: 'ENOENT' }),
    );
  });

  it('unwraps an npm shim into node and its script, with the window hidden, on Windows', () => {
    const dir = tempDir('puddle-shim-');
    writeFileSync(join(dir, 'codex.cmd'), NPM_SHIM);
    writeFileSync(join(dir, 'agent.mjs'), '');
    writeFileSync(join(dir, 'node.exe'), ''); // the shim prefers a node beside it
    const spec = agentSpawnSpec('codex', ['login', 'status'], { env: { PATH: dir } }, 'win32');
    expect(spec.file).toBe(join(dir, 'node.exe'));
    expect(spec.args).toEqual([join(dir, 'agent.mjs'), 'login', 'status']);
    expect(spec.options.windowsHide).toBe(true);
    expect(spec.options.windowsVerbatimArguments).toBeUndefined();
  });

  it('runs an installed agent CLI by name and returns its output', async () => {
    const dir = tempDir('puddle-agent-bin-');
    writeFakeExecutable(
      dir,
      'puddle-fake-cli',
      'process.stdout.write(`v1.2.3 ${process.argv.slice(2).join(",")}`);',
    );
    const PATH = [dir, dirname(process.execPath)].join(delimiter);
    const { stdout } = await execAgent('puddle-fake-cli', ['--version', 'a b'], {
      env: agentEnv({ PATH }),
    });
    expect(stdout).toBe('v1.2.3 --version,a b');
  });

  it('reports a failing exit with its code and output', async () => {
    const dir = tempDir('puddle-agent-bin-');
    writeFakeExecutable(
      dir,
      'puddle-failing-cli',
      'process.stdout.write("out"); process.stderr.write("err"); process.exit(3);',
    );
    const PATH = [dir, dirname(process.execPath)].join(delimiter);
    await expect(
      execAgent('puddle-failing-cli', [], { env: agentEnv({ PATH }) }),
    ).rejects.toMatchObject({ code: 3, stdout: 'out', stderr: 'err' });
  });

  it.skipIf(!windows)(
    'ends the whole Windows process tree when a probe exceeds its maxBuffer',
    async () => {
      const dir = tempDir('puddle-agent-bin-');
      writeTreeCli(dir);
      const pidFile = join(dir, 'grandchild.pid');
      const PATH = [dir, dirname(process.execPath)].join(delimiter);
      await expect(
        execAgent('puddle-tree-cli', [pidFile, 'flood'], {
          env: agentEnv({ PATH }),
          maxBuffer: 64 * 1024,
        }),
      ).rejects.toMatchObject({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
      const grandchild = Number(readFileSync(pidFile, 'utf8'));
      grandchildren.push(grandchild);
      await until(() => !isPidAlive(grandchild));
    },
    30_000,
  );

  it.skipIf(!windows)(
    'ends the whole Windows process tree when a probe exceeds its timeout',
    async () => {
      const dir = tempDir('puddle-agent-bin-');
      writeTreeCli(dir);
      const pidFile = join(dir, 'grandchild.pid');
      const PATH = [dir, dirname(process.execPath)].join(delimiter);
      // The deadline is injected: it passes once the grandchild has started.
      let expire: (() => void) | undefined;
      const probe = execAgent(
        'puddle-tree-cli',
        [pidFile, 'wait'],
        { env: agentEnv({ PATH }), timeout: 60_000 },
        'win32',
        {
          setDeadline: (_ms, fire) => {
            expire = fire;
            return () => undefined;
          },
        },
      );
      const settled = probe.catch((error: unknown) => error);
      await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8') !== '');
      const grandchild = Number(readFileSync(pidFile, 'utf8'));
      grandchildren.push(grandchild);
      expect(expire).toBeDefined();
      expire!();
      expect(await settled).toMatchObject({ killed: true, code: null });
      await until(() => !isPidAlive(grandchild));
    },
    30_000,
  );

  it('merges overrides into a copied environment without duplicate Windows keys', () => {
    expect(agentEnv({ CODEX_HOME: '/cfg' }, 'linux', { Path: 'p', CODEX_HOME: 'old' })).toEqual({
      Path: 'p',
      CODEX_HOME: '/cfg',
    });
    expect(
      agentEnv({ PATH: 'new', CODEX_HOME: 'c' }, 'win32', { Path: 'old', codex_home: 'x' }),
    ).toEqual({ Path: 'new', codex_home: 'c' });
  });

  it('leaves the daemon’s working-directory search setting out of a Windows agent’s environment', () => {
    // An agent's batch scripts find a sibling tool by bare name, as in any console.
    const base = { Path: 'p', NoDefaultCurrentDirectoryInExePath: 'puddle' };
    expect(agentEnv({ CODEX_HOME: 'c' }, 'win32', base)).toEqual({ Path: 'p', CODEX_HOME: 'c' });
    expect(agentEnv({}, 'linux', base)).toEqual(base);
    // A value the user set themselves stays.
    expect(agentEnv({}, 'win32', { NoDefaultCurrentDirectoryInExePath: '1' })).toEqual({
      NoDefaultCurrentDirectoryInExePath: '1',
    });
  });
});
