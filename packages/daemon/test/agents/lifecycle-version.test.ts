import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { system32Path } from '@puddle/shared/node/platform';
import { lifecycleVersionAtLeast } from '../../src/agents/lifecycle-version.js';
import { versionExecutableIdentity } from '../../src/agents/version-cache.js';
import { writeFakeExecutable } from '../helpers/fake-executable.js';

const windows = process.platform === 'win32';
const directories: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/**
 * Installs `fixture-agent` in `directory`, printing `agent <version>` and
 * appending `x` to `count` when given, and returns its path: a `/bin/sh`
 * script on POSIX, an npm shim around a Node script on Windows (which has no
 * shell scripts that run by name).
 */
function install(directory: string, version: string, count?: string): string {
  if (!windows) {
    const binary = join(directory, 'fixture-agent');
    writeFileSync(
      binary,
      `#!/bin/sh\n${count ? `printf x >> '${count}'\n` : ''}printf 'agent ${version}\\n'\n`,
      { mode: 0o700 },
    );
    return binary;
  }
  return writeFakeExecutable(
    directory,
    'fixture-agent',
    "import { appendFileSync } from 'node:fs';\n" +
      (count ? `appendFileSync(${JSON.stringify(count)}, 'x');\n` : '') +
      `process.stdout.write('agent ${version}\\n');\n`,
  );
}

/** A service manager's PATH, without the user's agent installation. */
const SERVICE_PATH = windows ? dirname(system32Path('cmd.exe')) : '/usr/bin:/bin';
/** The launch PATH naming `directory`; Windows shims also need Node's directory. */
const launchPath = (directory: string) =>
  windows ? [directory, dirname(process.execPath)].join(delimiter) : directory;

it('uses the launch PATH and does not reuse a service-environment failure', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'puddle-version-env-'));
  directories.push(directory);
  install(directory, '1.2.3');
  vi.stubEnv('PATH', SERVICE_PATH);
  await expect(lifecycleVersionAtLeast('fixture-agent', ['--version'], [1, 2, 3])).resolves.toBe(
    false,
  );
  await expect(
    lifecycleVersionAtLeast('fixture-agent', ['--version'], [1, 2, 3], {
      PATH: launchPath(directory),
    }),
  ).resolves.toBe(true);
  expect(process.env.PATH).toBe(SERVICE_PATH);
});

it('shares one version observation across capability floors and expires after CLI replacement', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'puddle-version-cache-'));
  directories.push(directory);
  const count = join(directory, 'calls');
  const binary = install(directory, '1.2.3', count);
  expect(
    await Promise.all([
      lifecycleVersionAtLeast(binary, ['--version'], [1, 0, 0]),
      lifecycleVersionAtLeast(binary, ['--version'], [2, 0, 0], undefined, true),
      lifecycleVersionAtLeast(binary, ['--version'], [1, 2, 3]),
    ]),
  ).toEqual([true, false, true]);
  expect(readFileSync(count, 'utf8')).toBe('x');
  install(directory, '2.0.0', count);
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 30_001);
  try {
    expect(await lifecycleVersionAtLeast(binary, ['--version'], [2, 0, 0])).toBe(true);
    expect(readFileSync(count, 'utf8')).toBe('xx');
  } finally {
    clock.mockRestore();
  }
});

it('keeps mandatory ownership checks strict when an optional check already failed', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'puddle-version-missing-'));
  directories.push(directory);
  const binary = join(directory, 'missing');
  expect(await lifecycleVersionAtLeast(binary, ['--version'], [1, 0, 0])).toBe(false);
  await expect(
    lifecycleVersionAtLeast(binary, ['--version'], [2, 0, 0], undefined, true),
  ).rejects.toThrow('Cannot verify');
});

it('reuses a private observation across owners but invalidates executable and environment changes', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'puddle-version-owners-'));
  directories.push(directory);
  const count = join(directory, 'calls');
  const binary = install(directory, '1.2.3', count);
  const probe = async (env: Record<string, string>, required = false) => {
    vi.resetModules(); // Independent runtimes have no shared JavaScript cache.
    const { lifecycleVersionAtLeast: check } =
      await import('../../src/agents/lifecycle-version.js');
    return check(binary, ['--version'], [1, 2, 3], env, required, directory);
  };
  expect(await probe({ PUDDLE_AGENT_HELPER_DIR: '/owner/one' })).toBe(true);
  expect(await probe({ PUDDLE_AGENT_HELPER_DIR: '/owner/two' })).toBe(true);
  expect(readFileSync(count, 'utf8')).toBe('x');
  expect(await probe({ PUDDLE_AGENT_HELPER_DIR: '/owner/three' }, true)).toBe(true);
  expect(readFileSync(count, 'utf8')).toBe('xx');
  install(directory, '0.9.0', count);
  expect(await probe({ PUDDLE_AGENT_HELPER_DIR: '/owner/four' })).toBe(false);
  expect(readFileSync(count, 'utf8')).toBe('xxx');
  expect(await probe({ GEMINI_CLI_HOME: '/another-account' })).toBe(false);
  expect(readFileSync(count, 'utf8')).toBe('xxxx');
});

it('does not renew a cached observation lifetime and ignores invalid stored observations', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'puddle-version-expiry-'));
  directories.push(directory);
  const count = join(directory, 'calls');
  const binary = install(directory, '1.2.3', count);
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  const probe = async () => {
    vi.resetModules();
    const { lifecycleVersionAtLeast: check } =
      await import('../../src/agents/lifecycle-version.js');
    return check(binary, ['--version'], [1, 2, 3], undefined, false, directory);
  };
  try {
    expect(await probe()).toBe(true);
    clock.mockReturnValue(now + 29_000);
    expect(await probe()).toBe(true);
    clock.mockReturnValue(now + 30_001);
    expect(await probe()).toBe(true);
    expect(readFileSync(count, 'utf8')).toBe('xx');
    writeFileSync(join(directory, '.puddle-cli-version.json'), 'x'.repeat(5000));
    expect(await probe()).toBe(true);
    expect(readFileSync(count, 'utf8')).toBe('xxx');
  } finally {
    clock.mockRestore();
  }
});

it('retries a failed probe once its observation expires', async () => {
  // A cold Windows shim can miss the probe's bound once; that must not disable
  // hooks for the daemon's lifetime (the fork kept failures one minute; the
  // shared 30 s expiry already covers it, on every OS).
  const directory = mkdtempSync(join(tmpdir(), 'puddle-version-retry-'));
  directories.push(directory);
  const env = { PATH: launchPath(directory) };
  const ready = join(directory, 'ready');
  // The same executable fails first and answers later: only expiry can re-probe it.
  if (windows) {
    writeFakeExecutable(
      directory,
      'fixture-agent',
      "import { existsSync } from 'node:fs';\n" +
        `if (!existsSync(${JSON.stringify(ready)})) process.exit(1);\n` +
        "process.stdout.write('agent 1.0.0\\n');\n",
    );
  } else {
    writeFileSync(
      join(directory, 'fixture-agent'),
      `#!/bin/sh\n[ -e '${ready}' ] || exit 1\nprintf 'agent 1.0.0\\n'\n`,
      { mode: 0o700 },
    );
  }
  expect(await lifecycleVersionAtLeast('fixture-agent', ['-V'], [1, 0, 0], env)).toBe(false);
  writeFileSync(ready, '');
  expect(await lifecycleVersionAtLeast('fixture-agent', ['-V'], [1, 0, 0], env)).toBe(false);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30_001);
  try {
    expect(await lifecycleVersionAtLeast('fixture-agent', ['-V'], [1, 0, 0], env)).toBe(true);
  } finally {
    clock.mockRestore();
  }
});

it('identifies a Windows CLI by the launcher PATHEXT resolves, under any Path spelling', () => {
  const directory = mkdtempSync(join(tmpdir(), 'puddle-version-identity-'));
  directories.push(directory);
  writeFileSync(join(directory, 'fixture-agent.cmd'), '@exit /b 0\r\n');
  // The injected Windows rules locate the `.cmd`; a bare `fixture-agent` is not it.
  const identity = versionExecutableIdentity('fixture-agent', { Path: directory }, 'win32');
  expect(identity).not.toBeNull();
  expect(identity!.split('\0')[0]!.toLowerCase()).toContain('fixture-agent.cmd');
  expect(versionExecutableIdentity('fixture-agent', { Path: '.' }, 'win32')).toBeNull();
  // POSIX keeps its own rule: no execute bit and no extension search.
  expect(versionExecutableIdentity('fixture-agent', { PATH: directory }, 'linux')).toBeNull();
});
