import { describe, expect, it } from 'vitest';
import { runtimeRetainedEventSchema, withRuntimeHostPlatform } from '@puddle/shared';
import { EnvOscFilter } from '../../src/pty/env-osc.js';

/**
 * OSC 7733 cwd reports follow the runtime protocol's host path rule
 * (`isQualifiedHostPath`), so every report the PTY layer keeps also parses as a
 * retained `cwd` event on the same platform. Runs on every OS with the
 * platform injected.
 */
const seq = (path: string) =>
  `\u001b]7733;cwd;${Buffer.from(path, 'utf8').toString('base64')}\u0007`;

function cwds(platform: NodeJS.Platform, paths: string[]): string[] {
  const { data, deltas } = new EnvOscFilter(platform).push(`a${paths.map(seq).join('')}b`);
  expect(data).toBe('ab');
  return deltas.map((delta) => (delta.op === 'cwd' ? delta.path : delta.op));
}

const REPORTS = [
  '/worktree/nested',
  '/tmp/name with spaces/ünï/',
  'relative/path',
  'c:\\Users\\a\\wt', // PowerShell's ProviderPath
  'C:/Users/a/wt/sub',
  'D:\\repo\\',
  '\\\\server\\share\\dir',
  '/c/repo', // Git Bash $PWD: refused on Windows, never translated
  '//server/share/dir',
  '\\rootless', // relative to the current drive
  'C:relative',
  '\\\\?\\C:\\device',
  '\\\\.\\pipe\\x',
  'relative\\path',
  '/a\0b',
];

describe('EnvOscFilter cwd reports', () => {
  it('keeps the POSIX rule off Windows: `/`-rooted reports only, byte for byte', () => {
    for (const platform of ['linux', 'darwin'] as const)
      expect(cwds(platform, REPORTS)).toEqual([
        '/worktree/nested',
        '/tmp/name with spaces/ünï/',
        '/c/repo',
        '//server/share/dir',
      ]);
  });

  it('takes drive and UNC paths on Windows, normalised, and refuses `/`-rooted ones', () => {
    expect(cwds('win32', REPORTS)).toEqual([
      'C:\\Users\\a\\wt',
      'C:\\Users\\a\\wt\\sub',
      'D:\\repo\\',
      '\\\\server\\share\\dir',
    ]);
  });

  it('keeps only reports that parse as retained cwd events on the same platform', () => {
    for (const platform of ['linux', 'darwin', 'win32'] as const) {
      const kept = cwds(platform, REPORTS);
      withRuntimeHostPlatform(platform, () => {
        for (const cwd of kept)
          expect(
            runtimeRetainedEventSchema.safeParse({
              t: 'cwd',
              cursor: 1,
              term: 'agent',
              generation: '00000000-0000-4000-8000-000000000001',
              cwd,
            }).success,
            `${platform} ${cwd}`,
          ).toBe(true);
      });
    }
  });
});
