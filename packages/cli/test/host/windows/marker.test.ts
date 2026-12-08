import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { readWindowsSupervisorMarker } from '../../../src/lib/host/windows/marker.js';

/**
 * The Windows home's supervision marker as Shut down reads it (P5b): the rules of the
 * daemon's own Windows reader, on any OS, in a temporary directory.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function home(): string {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-win-marker-'));
  dirs.push(dir);
  return dir;
}

it('reads task and detached, with the installer’s line ending', async () => {
  for (const [text, marker] of [
    ['task\n', 'task'],
    ['detached', 'detached'],
    ['task\r\n', 'task'],
  ] as const) {
    const at = home();
    writeFileSync(join(at, 'supervisor'), text);
    expect(await readWindowsSupervisorMarker(join(at, 'supervisor'))).toBe(marker);
  }
});

it('answers null for a missing marker or one Windows never writes', async () => {
  const at = home();
  expect(await readWindowsSupervisorMarker(join(at, 'supervisor'))).toBeNull();
  for (const text of ['systemd\n', 'nohup\n', 'none\n', '', 'task'.repeat(9)]) {
    writeFileSync(join(at, 'supervisor'), text);
    expect(await readWindowsSupervisorMarker(join(at, 'supervisor'))).toBeNull();
  }
});

it('never follows a link or reads a directory', async () => {
  const at = home();
  writeFileSync(join(at, 'elsewhere'), 'task\n');
  try {
    symlinkSync(join(at, 'elsewhere'), join(at, 'supervisor'), 'file');
  } catch {
    // Creating a link needs a privilege some Windows accounts lack: the directory case stays.
    mkdirSync(join(at, 'supervisor'));
  }
  expect(await readWindowsSupervisorMarker(join(at, 'supervisor'))).toBeNull();
});
