import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { homeOfReleaseNode, installedHome, stableNodePath } from '../../src/agents/stable-node.js';
import { managedHookEntry } from '../../src/agents/managed-helpers.js';
import { claudeStatusLineCommand } from '../../src/agents/claude-code/statusline.js';

/**
 * The stable interpreter path (stage 4 plan, S4-9): hook and status line
 * writers name `<home>\bin\current\bin\node.exe` only on win32, and only when
 * they run from an installed generation whose home selects a release with a
 * `node.exe`. The commands themselves run for real through each shell in
 * windows-hook-commands.test.ts, against such a junction path.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('homeOfReleaseNode', () => {
  it('finds the home of a node.exe inside one release generation', () => {
    expect(
      homeOfReleaseNode('C:\\Users\\a\\.puddle\\bin\\versions\\1.2.3~ab12\\bin\\node.exe'),
    ).toBe('C:\\Users\\a\\.puddle');
    expect(homeOfReleaseNode('D:\\h\\BIN\\Versions\\1.2.3-rc.1~z\\Bin\\NODE.EXE')).toBe('D:\\h');
  });

  it('refuses every other path', () => {
    for (const path of [
      'C:\\Program Files\\nodejs\\node.exe',
      'C:\\h\\bin\\versions\\1.2.3\\bin\\node.exe',
      'C:\\h\\bin\\versions\\1.2.3~ab\\node.exe',
      'C:\\h\\bin\\versions\\1.2.3~ab\\bin\\puddled.exe',
      'C:\\h\\bin\\current\\bin\\node.exe',
      'C:\\h\\other\\versions\\1.2.3~ab\\bin\\node.exe',
    ])
      expect(homeOfReleaseNode(path), path).toBeNull();
  });
});

describe('stableNodePath', () => {
  it('keeps execPath for POSIX writers and on a POSIX machine', () => {
    const exec = 'C:\\h\\bin\\versions\\1.2.3~ab\\bin\\node.exe';
    expect(stableNodePath('linux', exec, { realOs: 'win32' })).toBe(exec);
    expect(stableNodePath('darwin', exec, { realOs: 'win32' })).toBe(exec);
    expect(stableNodePath('win32', exec, { realOs: 'linux' })).toBe(exec);
    expect(stableNodePath('linux', '/usr/bin/node', { realOs: 'linux' })).toBe('/usr/bin/node');
  });

  it("keeps the test runner's own Node, which no home installed", () => {
    expect(installedHome(process.execPath)).toBeNull();
    expect(stableNodePath('win32')).toBe(process.execPath);
    expect(managedHookEntry('C:\\cfg', 'x.mjs', [], 'win32').command).toBe(
      managedHookEntry('C:\\cfg', 'x.mjs', [], 'win32', process.execPath).command,
    );
  });
});

describe.runIf(process.platform === 'win32')('stableNodePath on an installed home', () => {
  function installedRelease(): { home: string; generationNode: string; current: string } {
    const root = mkdtempSync(join(tmpdir(), 'puddle-stable-node-'));
    dirs.push(root);
    const home = join(realpathSync.native(root), 'home');
    const generation = join(home, 'bin', 'versions', '1.0.0~t1');
    mkdirSync(join(generation, 'bin'), { recursive: true });
    const generationNode = join(generation, 'bin', 'node.exe');
    copyFileSync(process.execPath, generationNode);
    const current = join(home, 'bin', 'current');
    symlinkSync(generation, current, 'junction');
    return { home, generationNode, current };
  }

  it('names the current junction, and every hook writer uses it', () => {
    const { home, generationNode } = installedRelease();
    const stable = win32.join(home, 'bin', 'current', 'bin', 'node.exe');
    expect(installedHome(generationNode)).toBe(home);
    expect(stableNodePath('win32', generationNode)).toBe(stable);
    // The junction path canonicalises to the same generation, so it is stable too.
    expect(stableNodePath('win32', stable)).toBe(stable);
    // POSIX writers on the same machine never change.
    expect(stableNodePath('linux', generationNode)).toBe(generationNode);
    const node = stableNodePath('win32', generationNode);
    expect(managedHookEntry('C:\\cfg', 'puddle-signal.mjs', [], 'win32', node).command).toBe(
      `${stable.replaceAll('\\', '/')} C:/cfg/puddle-hooks-v1.mjs puddle-signal.mjs`,
    );
    expect(claudeStatusLineCommand('C:\\cfg', 'win32', node)).toContain(
      stable.replaceAll('\\', '/'),
    );
  });

  it('keeps execPath when the selector is absent or the release has no node.exe', () => {
    const { generationNode, current } = installedRelease();
    unlinkSync(current);
    expect(stableNodePath('win32', generationNode)).toBe(generationNode);
    // The selected release has no node.exe: nothing stable to name.
    const other = installedRelease();
    const bare = join(other.home, 'bin', 'versions', '1.0.0~t2');
    mkdirSync(bare);
    unlinkSync(other.current);
    symlinkSync(bare, other.current, 'junction');
    expect(stableNodePath('win32', other.generationNode)).toBe(other.generationNode);
  });
});
