import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CONSOLE_OUTPUT, consoleAttached } from '../../src/git/exec.js';

// The child opens the console device exactly as consoleAttached does and
// writes what it found to a file, since a detached child has no stdout.
const PROBE = `
const fs = require('node:fs');
let found = 'console';
try { fs.closeSync(fs.openSync(process.argv[1], 'r+')); } catch (error) { found = 'none'; }
fs.writeFileSync(process.argv[2], found);
`;

const directory = mkdtempSync(join(tmpdir(), 'puddle-console-probe-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

function probe(name: string, options: { detached: boolean }): Promise<string> {
  const out = join(directory, `${name}.txt`);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', PROBE, CONSOLE_OUTPUT, out], {
      stdio: 'ignore',
      // Hidden: a windowless console of its own. Detached: no console at all.
      // Neither can show a window.
      windowsHide: true,
      detached: options.detached,
    });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code !== 0) reject(new Error(`probe ${name} exited ${code}`));
      else resolve(readFileSync(out, 'utf8'));
    });
  });
}

describe.skipIf(process.platform !== 'win32')(
  'the console device git uses to decide windowsHide (Windows only: the device exists only there)',
  () => {
    it('opens in a process with a windowless console and not in one without a console', async () => {
      expect(await probe('hidden', { detached: false })).toBe('console');
      expect(await probe('detached', { detached: true })).toBe('none');
    });

    it('answers in the test process without throwing', () => {
      expect(typeof consoleAttached()).toBe('boolean');
    });
  },
);
