/**
 * Spool files of the export reader (memory and history M3): creating one never
 * fails in an untyped way, and removing one never throws.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HistoryError } from '../../../src/history/errors.js';
import { SpoolFile } from '../../../src/history/import/spool.js';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'puddle-history-spool-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('spool file', () => {
  it('refuses a name that already exists with a typed error', async () => {
    writeFileSync(join(root, 'taken.spool'), 'left by an earlier read');
    let caught: unknown;
    try {
      await SpoolFile.create(root, 'taken.spool');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(HistoryError);
    expect((caught as HistoryError).code).toBe('history_import_unreadable');
    expect((caught as HistoryError).details.reason).toBe('spool');
  });

  it('never throws when it cannot be removed, and removes it on a later call', async () => {
    let removed = 0;
    const file = await SpoolFile.create(root, 'held.spool', () => removed++);
    await file.seal();
    const path = join(root, 'held.spool');
    // A directory in its place makes the removal fail on every OS.
    rmSync(path);
    mkdirSync(path);
    expect(await file.remove()).toBe(false);
    expect(removed).toBe(0);
    rmSync(path, { recursive: true });
    writeFileSync(path, 'back');
    expect(await file.remove()).toBe(true);
    expect(removed).toBe(1);
    expect(existsSync(path)).toBe(false);
    expect(await file.remove()).toBe(true);
    expect(removed).toBe(1);
  });
});
