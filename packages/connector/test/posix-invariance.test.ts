import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

/**
 * The connector's systemd unit and launchd plist, and the systemctl and
 * launchctl argv that enable them, pinned byte for byte (docs/engineering/host/windows-native.md,
 * decision 1): Windows support must never change what a POSIX service
 * manager receives. Nothing is registered: `execFileSync` is recorded and the
 * account's home is a temporary directory. Linux is the reference.
 */

const calls = vi.hoisted(() => [] as Array<{ file: string; args: string[] }>);
const state = vi.hoisted(() => ({ home: '', loaded: false }));

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFileSync: (file: string, args: string[]) => {
    calls.push({ file, args: [...args] });
    if (file === 'launchctl' && args[0] === 'print' && !state.loaded)
      throw new Error('Could not find service');
    return Buffer.alloc(0);
  },
}));
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  homedir: () => state.home,
}));

import { installConnectorSupervisor } from '../src/supervisor.js';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const step of cleanup.splice(0).reverse()) step();
});

/** An account home and a Puddle home whose supervisor marker says `kind`. */
function fixture(kind: 'systemd' | 'launchd') {
  const root = mkdtempSync(join(tmpdir(), 'puddle-connector-invariance-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  state.home = join(root, 'account');
  mkdirSync(state.home);
  const home = join(root, 'home', '.puddle');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeFileSync(join(home, 'supervisor'), `${kind}\n`, { mode: 0o600 });
  return { root, home };
}

/**
 * The fixture's paths made `<home>` and `<account>`. A Windows run joins
 * them with backslashes, which the unit format then doubles: both become
 * '/', so a run there compares with the Linux reference. Off Windows the
 * text is otherwise untouched.
 */
function clean(text: string, root: string): string {
  let out = text;
  if (process.platform === 'win32') {
    for (const [path, name] of [
      [join(root, 'home', '.puddle'), '<home>'],
      [state.home, '<account>'],
    ] as const) {
      out = out.replaceAll(path.replaceAll('\\', '\\\\'), name).replaceAll(path, name);
    }
    return out.replaceAll('\\\\', '/').replaceAll('\\', '/');
  }
  return out
    .replaceAll(join(root, 'home', '.puddle'), '<home>')
    .replaceAll(state.home, '<account>');
}

/** Every file written under the account home, by '/'-separated relative path. */
function written(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else
        files[relative(state.home, path).split('\\').join('/')] = clean(
          readFileSync(path, 'utf8'),
          root,
        );
    }
  };
  walk(state.home);
  return files;
}

it('writes the same systemd unit and runs the same systemctl commands', async () => {
  calls.length = 0;
  const { root, home } = fixture('systemd');
  installConnectorSupervisor(home);
  await expect(
    `${JSON.stringify({ files: written(root), commands: calls }, null, 2)}\n`,
  ).toMatchFileSnapshot('./__snapshots__/posix-systemd.json');
});

/**
 * launchd's domain is the account's uid. Windows has no process.getuid, so a
 * Windows run lends one for exactly the synchronous install call and takes
 * it back before anything else can run: no other code ever sees it.
 */
function withUid(install: () => void): void {
  if (typeof process.getuid === 'function') return install();
  Object.defineProperty(process, 'getuid', { value: () => 501, configurable: true });
  try {
    install();
  } finally {
    delete (process as { getuid?: unknown }).getuid;
  }
}

it('writes the same launchd plist and runs the same launchctl commands', async () => {
  const steps: Record<string, unknown> = {};
  for (const loaded of [false, true]) {
    calls.length = 0;
    state.loaded = loaded;
    const { root, home } = fixture('launchd');
    withUid(() => installConnectorSupervisor(home));
    steps[loaded ? 'already loaded' : 'first installation'] = {
      files: written(root),
      commands: calls.map(({ file, args }) => ({
        file,
        args: args.map((arg) => clean(arg, root).replace(/^gui\/\d+/, 'gui/<uid>')),
      })),
    };
  }
  state.loaded = false;
  await expect(`${JSON.stringify(steps, null, 2)}\n`).toMatchFileSnapshot(
    './__snapshots__/posix-launchd.json',
  );
});
