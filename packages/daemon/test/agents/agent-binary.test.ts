import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  assertBinaryAvailable,
  clearBinaryCache,
  isBinaryAvailable,
  resolveBinary,
} from '../../src/agents/binary.js';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { ApiError } from '../../src/http/errors.js';
import { fakeAdapter } from '../helpers/daemon-fixtures.js';

const ABSENT = 'puddle-nonexistent-agent';
const windows = process.platform === 'win32';
/** What a launcher is called on this OS: Windows has no execute bit, PATHEXT decides. */
const launcher = (name: string) => (windows ? `${name}.cmd` : name);

describe('agent binary resolution', () => {
  const originalPath = process.env.PATH;

  beforeEach(() => clearBinaryCache());
  afterEach(() => {
    process.env.PATH = originalPath;
    clearBinaryCache();
  });

  it('resolves a binary that is on PATH', () => {
    // Windows has no `sh` on a plain PATH; Node's own directory is always there.
    const found = resolveBinary(windows ? 'node' : 'sh');
    expect(found).not.toBeNull();
    expect(found).toMatch(windows ? /\\node\.exe$/i : /\/sh$/);
  });

  it('returns null for a binary that is not installed', () => {
    expect(resolveBinary(ABSENT)).toBeNull();
  });

  it('ignores a non-executable file of the same name', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-bin-'));
    writeFileSync(join(dir, ABSENT), '#!/bin/sh\n', { mode: 0o644 });
    process.env.PATH = dir;
    expect(resolveBinary(ABSENT)).toBeNull();

    if (windows) {
      // Windows: a file without a PATHEXT extension never runs by name; a shim does.
      writeFileSync(join(dir, `${ABSENT}.cmd`), '@exit /b 0\r\n');
      clearBinaryCache();
      expect(resolveBinary(ABSENT)).toBe(join(dir, `${ABSENT}.cmd`));
      return;
    }
    // Same file, now executable — the mode is what decides.
    chmodSync(join(dir, ABSENT), 0o755);
    clearBinaryCache();
    expect(resolveBinary(ABSENT)).toBe(join(dir, ABSENT));
  });

  it('serves a cached result until the cache is cleared', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-bin-'));
    writeFileSync(join(dir, launcher(ABSENT)), '#!/bin/sh\n', { mode: 0o755 });
    expect(resolveBinary(ABSENT)).toBeNull(); // not on PATH yet, and now cached

    process.env.PATH = dir;
    expect(resolveBinary(ABSENT)).toBeNull(); // still the cached miss
    clearBinaryCache();
    expect(resolveBinary(ABSENT)).toBe(join(dir, launcher(ABSENT)));
  });

  it('treats a name containing a slash as a path rather than searching PATH', () => {
    const path = windows ? process.execPath : '/bin/sh';
    expect(resolveBinary(path)).toBe(path);
    expect(resolveBinary('./nope/sh')).toBeNull();
  });

  it.runIf(windows)('never resolves a bare Windows name from the working directory', () => {
    // cmd.exe would run `.\<name>.cmd`; the daemon searches absolute PATH entries only.
    const dir = mkdtempSync(join(tmpdir(), 'puddle-bin-cwd-'));
    writeFileSync(join(dir, `${ABSENT}.cmd`), '@exit /b 0\r\n');
    const cwd = process.cwd();
    process.env.PATH = `.;${dir.slice(2)}`; // relative and drive-relative entries
    try {
      process.chdir(dir);
      expect(resolveBinary(ABSENT)).toBeNull();
    } finally {
      process.chdir(cwd);
    }
  });
});

describe('assertBinaryAvailable', () => {
  beforeEach(() => clearBinaryCache());

  it('passes for an installed adapter', () => {
    expect(isBinaryAvailable(fakeAdapter())).toBe(true);
    expect(() => assertBinaryAvailable(fakeAdapter())).not.toThrow();
  });

  it('throws 424 agent_not_installed naming the binary and the escape hatch', () => {
    const adapter: AgentAdapter = fakeAdapter({ binary: ABSENT });
    expect(isBinaryAvailable(adapter)).toBe(false);
    try {
      assertBinaryAvailable(adapter);
      expect.unreachable('should have thrown');
    } catch (e) {
      const err = e as ApiError;
      expect(err).toBeInstanceOf(ApiError);
      expect(err.status).toBe(424);
      expect(err.code).toBe('agent_not_installed');
      expect(err.message).toContain(ABSENT);
      expect(err.message).toContain('Fake Agent');
      expect(err.message).toContain('agent search path');
    }
  });
});
