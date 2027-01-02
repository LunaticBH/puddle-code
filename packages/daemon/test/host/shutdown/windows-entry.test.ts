import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hostShutdownServicesResultSchema } from '@puddle/shared';

/**
 * The helper's Shut down verbs on a native Windows home (fork 74), through the entry with
 * its canonical paths. The release's executables and selector are stand-ins naming this
 * test's own Node; the lock, the marker and the supervisor pipe are real, in a temporary
 * home where no supervisor runs. Nothing is started or stopped.
 */

const RELEASE = vi.hoisted(() => ({ path: '' }));
vi.mock('@puddle/shared/node/host-control', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@puddle/shared/node/host-control')>()),
  windowsHostExecutables: (_home: string, release: string) => ({
    release_path: release,
    node_path: realpathSync.native(process.execPath),
    entry_path: RELEASE.path,
  }),
}));
vi.mock('@puddle/shared/node/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@puddle/shared/node/platform')>();
  return {
    ...actual,
    readSelector: (home: string, selector: string) =>
      selector === 'current'
        ? { name: 'release', path: join(realpathSync.native(home), 'release') }
        : actual.readSelector(home, selector as never),
  };
});

import { runHostInstallationEntry } from '../../../src/host/installation/entry.js';

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

describe.runIf(process.platform === 'win32')('the Shut down verbs on a Windows home', () => {
  it.each(['--inspect-shutdown', '--stop-services', '--withdraw-exit'])(
    'answers %s with a parsable result and refuses a home with no supervisor',
    async (verb) => {
      const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'puddle-shutdown-entry-')));
      homes.push(home);
      writeFileSync(join(home, 'supervisor'), 'task\n');
      const entry = join(home, 'release', 'daemon', 'host-update.mjs');
      mkdirSync(join(home, 'release', 'daemon'), { recursive: true });
      writeFileSync(entry, '');
      RELEASE.path = entry;
      const lines: string[] = [];
      const log = vi.spyOn(console, 'log').mockImplementation((line: string) => {
        lines.push(line);
      });
      const attempt = randomUUID();
      try {
        expect(
          await runHostInstallationEntry(
            ['--home', home, verb, '--attempt', attempt],
            entry,
            'win32',
          ),
        ).toBe(true);
      } finally {
        log.mockRestore();
      }
      const result = hostShutdownServicesResultSchema.parse(JSON.parse(lines[0]!));
      expect(result).toMatchObject({ attempt_id: attempt, supervisor: 'windows_task' });
      if (verb === '--withdraw-exit') expect(result.refusal).toBeNull();
      else expect(result.refusal).toBe('unsupported_supervision');
      expect(result.journal).toBe('absent');
    },
  );
});
