import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { readSupervisorMarker } from '../../../src/host/supervision/marker.js';

/**
 * The Windows branch of the supervision marker (stage 4 plan, S4-5). It reads
 * plain files with no owner or mode check, so it runs on every OS with an
 * injected platform. Only the junction case needs Windows.
 */
const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});
function home(marker?: string | Buffer): string {
  const made = realpathSync(mkdtempSync(join(tmpdir(), 'puddle-windows-marker-')));
  homes.push(made);
  if (marker !== undefined) writeFileSync(join(made, 'supervisor'), marker);
  return made;
}

it.each(['task', 'detached', 'task\n', 'detached\r\n'])('accepts %j', async (marker) => {
  expect(await readSupervisorMarker(home(marker), undefined, { platform: 'win32' })).toBe(
    marker.trim(),
  );
});

it.each(['systemd', 'launchd', 'nohup', 'none', '', 'Task'])(
  'refuses %j, which is no Windows marker',
  async (marker) => {
    await expect(
      readSupervisorMarker(home(marker), undefined, { platform: 'win32' }),
    ).rejects.toThrow('Invalid supervisor marker');
  },
);

it('keeps the 32-byte bound and refuses a missing marker or a directory', async () => {
  await expect(
    readSupervisorMarker(home(`task${' '.repeat(29)}`), undefined, { platform: 'win32' }),
  ).rejects.toThrow('Invalid supervisor marker');
  await expect(readSupervisorMarker(home(), undefined, { platform: 'win32' })).rejects.toThrow(
    expect.objectContaining({ code: 'ENOENT' }),
  );
  const directory = home();
  mkdirSync(join(directory, 'supervisor'));
  await expect(readSupervisorMarker(directory, undefined, { platform: 'win32' })).rejects.toThrow(
    'Invalid supervisor marker',
  );
});

it('refuses a marker replaced between its lstat and its open', async () => {
  const made = home('task');
  const other = join(made, 'other');
  writeFileSync(other, 'task');
  const replaced = () => lstat(other, { bigint: true });
  await expect(
    readSupervisorMarker(made, undefined, { platform: 'win32', lstat: replaced }),
  ).rejects.toThrow('Invalid supervisor marker');
  // The same lstat, injected, still accepts the unchanged file.
  await expect(
    readSupervisorMarker(made, undefined, {
      platform: 'win32',
      lstat: (path) => lstat(path, { bigint: true }),
    }),
  ).resolves.toBe('task');
});

it.runIf(process.platform === 'win32')('refuses a junction at the marker', async () => {
  const made = home();
  const target = join(made, 'target');
  mkdirSync(target);
  symlinkSync(target, join(made, 'supervisor'), 'junction');
  await expect(readSupervisorMarker(made, undefined)).rejects.toThrow('Invalid supervisor marker');
});
