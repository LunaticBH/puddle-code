import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { JsonFileError, updateJsonFile } from '../../../src/agents/accounts/json-file.js';

function file(content?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-json-file-'));
  const path = join(dir, 'settings.json');
  if (content !== undefined) writeFileSync(path, content);
  return path;
}

describe('updateJsonFile', () => {
  it('merges a key and keeps unknown keys intact', () => {
    const path = file(JSON.stringify({ theme: 'dark', nested: { keep: [1, 2] } }));
    const written = updateJsonFile(path, (value) => ({ ...value, cleanupPeriodDays: 3650 }), {
      onCorrupt: 'abort',
    });
    expect(written).toBe(true);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      theme: 'dark',
      nested: { keep: [1, 2] },
      cleanupPeriodDays: 3650,
    });
    expect(readFileSync(path, 'utf8').endsWith('}\n')).toBe(true);
  });

  it('creates a missing file with private permissions', () => {
    const path = file();
    updateJsonFile(path, () => ({ a: 1 }), { onCorrupt: 'abort' });
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ a: 1 });
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('writes nothing when the mutation returns undefined', () => {
    const path = file('{"a":1}');
    const before = statSync(path).mtimeMs;
    expect(updateJsonFile(path, () => undefined, { onCorrupt: 'abort' })).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe('{"a":1}');
    expect(statSync(path).mtimeMs).toBe(before);
  });

  it('leaves no temporary file behind', () => {
    const path = file('{}');
    updateJsonFile(path, (value) => ({ ...value, a: 1 }), { onCorrupt: 'abort' });
    expect(readdirSync(join(path, '..'))).toEqual(['settings.json']);
  });

  it('aborts on a corrupt file without changing it', () => {
    const corrupt = '{"token": "sk-secret-value", oops';
    const path = file(corrupt);
    expect(() => updateJsonFile(path, () => ({ a: 1 }), { onCorrupt: 'abort' })).toThrow(
      JsonFileError,
    );
    expect(readFileSync(path, 'utf8')).toBe(corrupt);
    expect(readdirSync(join(path, '..'))).toEqual(['settings.json']);
  });

  it('treats JSON that is not an object as corrupt', () => {
    for (const content of ['[1,2]', 'null', '42', '"text"']) {
      const path = file(content);
      expect(() => updateJsonFile(path, () => ({ a: 1 }), { onCorrupt: 'abort' })).toThrow(
        JsonFileError,
      );
      expect(readFileSync(path, 'utf8')).toBe(content);
    }
  });

  it('never quotes file content in its error', () => {
    const path = file('{"token": "sk-secret-value", oops');
    let error: unknown;
    try {
      updateJsonFile(path, () => ({}), { onCorrupt: 'abort' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(JsonFileError);
    const text = `${(error as Error).message}\n${(error as Error).stack ?? ''}\n${String(
      (error as Error).cause ?? '',
    )}`;
    expect(text).not.toContain('sk-secret');
    expect(text).not.toContain('token');
    expect((error as JsonFileError).code).toBe('corrupt');
  });

  it('replaces a corrupt file with the mutation of an empty object when asked to', () => {
    const path = file('not json');
    updateJsonFile(path, (value) => ({ ...value, a: 1 }), { onCorrupt: 'replace' });
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ a: 1 });
  });

  it('retries when the file changes between read and rename', () => {
    const path = file(JSON.stringify({ base: true }));
    let calls = 0;
    updateJsonFile(
      path,
      (value) => {
        calls += 1;
        // Another writer lands while this one is mid-update.
        if (calls === 1) writeFileSync(path, JSON.stringify({ base: true, other: 'writer' }));
        return { ...value, ours: 1 };
      },
      { onCorrupt: 'abort' },
    );
    expect(calls).toBe(2);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      base: true,
      other: 'writer',
      ours: 1,
    });
  });

  it('notices a file that appears between read and rename', () => {
    const path = file();
    let calls = 0;
    updateJsonFile(
      path,
      (value) => {
        calls += 1;
        if (calls === 1) writeFileSync(path, JSON.stringify({ other: 'writer' }));
        return { ...value, ours: 1 };
      },
      { onCorrupt: 'abort' },
    );
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ other: 'writer', ours: 1 });
  });

  it('gives up after three contended attempts and keeps the other writer', () => {
    const path = file('{}');
    let calls = 0;
    expect(() =>
      updateJsonFile(
        path,
        (value) => {
          calls += 1;
          writeFileSync(path, JSON.stringify({ other: calls }));
          return { ...value, ours: 1 };
        },
        { onCorrupt: 'abort' },
      ),
    ).toThrow(JsonFileError);
    expect(calls).toBe(3);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ other: 3 });
    expect(readdirSync(join(path, '..'))).toEqual(['settings.json']);
  });

  it('does not create the file when the mutation throws', () => {
    const path = file();
    expect(() =>
      updateJsonFile(
        path,
        () => {
          throw new Error('refused');
        },
        { onCorrupt: 'abort' },
      ),
    ).toThrow('refused');
    expect(existsSync(path)).toBe(false);
  });
});
