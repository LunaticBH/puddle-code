import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LEDGER_FILE,
  SharedItemRefusal,
  adoptManagedFile,
  resetManagedFile,
  syncManagedFiles,
  type ManagedFile,
} from '../../../src/agents/accounts/shared-files.js';

/**
 * A live agent can write the account's copy while upkeep replaces it. The
 * hook below runs that write just before the first rename or link the sync
 * makes, which is after every check a check-then-rename could do.
 */
const race = vi.hoisted(() => ({
  before: null as null | (() => void),
  /** Runs every time a ledger write creates its temporary file, after it read the ledger. */
  ledgerTemp: null as null | (() => void),
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const fire = () => {
    const before = race.before;
    race.before = null;
    before?.();
  };
  const openSync = ((path: Parameters<typeof actual.openSync>[0], ...rest: unknown[]) => {
    if (String(path).includes('.puddle-shared.json.') && String(path).endsWith('.tmp')) {
      race.ledgerTemp?.();
    }
    return (actual.openSync as (...args: unknown[]) => number)(path, ...rest);
  }) as typeof actual.openSync;
  const renameSync: typeof actual.renameSync = (from, to) => {
    fire();
    actual.renameSync(from, to);
  };
  const linkSync: typeof actual.linkSync = (existing, created) => {
    fire();
    actual.linkSync(existing, created);
  };
  return {
    ...actual,
    default: { ...actual, renameSync, linkSync, openSync },
    renameSync,
    linkSync,
    openSync,
  };
});

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

let configDir: string;
let sharedDir: string;
let file: ManagedFile;

beforeEach(() => {
  race.before = null;
  race.ledgerTemp = null;
  const root = mkdtempSync(join(tmpdir(), 'puddle-shared-files-'));
  configDir = join(root, 'account');
  sharedDir = join(root, 'shared');
  mkdirSync(configDir);
  mkdirSync(sharedDir);
  file = {
    category: 'claude_md',
    name: 'CLAUDE.md',
    source: join(sharedDir, 'CLAUDE.md'),
    target: join(configDir, 'CLAUDE.md'),
  };
  writeFileSync(file.source, '# revised shared rules\n');
});

function recordLedger(content: string): void {
  writeFileSync(
    join(configDir, LEDGER_FILE),
    JSON.stringify({ version: 1, files: { 'CLAUDE.md': sha256(content) } }),
  );
}

describe('replacing an account copy during a concurrent write', () => {
  it('keeps an edit that lands after the checks and reports a local change', () => {
    writeFileSync(file.target, '# old shared rules\n');
    recordLedger('# old shared rules\n');
    race.before = () => writeFileSync(file.target, '# memory written by Claude just now\n');
    const report = syncManagedFiles(configDir, [file], true);
    expect(readFileSync(file.target, 'utf8')).toBe('# memory written by Claude just now\n');
    expect(report.items).toEqual([
      { category: 'claude_md', name: 'CLAUDE.md', state: 'local_change', changed: false },
    ]);
    expect(readdirSync(configDir).sort()).toEqual(['CLAUDE.md', LEDGER_FILE]);
  });

  it('keeps a copy created after the checks found none', () => {
    race.before = () => writeFileSync(file.target, '# created by Claude just now\n');
    const report = syncManagedFiles(configDir, [file], true);
    expect(readFileSync(file.target, 'utf8')).toBe('# created by Claude just now\n');
    expect(report.items[0]?.state).toBe('local_change');
    expect(readdirSync(configDir)).toEqual(['CLAUDE.md']);
  });

  it('still replaces a copy nobody touched', () => {
    writeFileSync(file.target, '# old shared rules\n');
    recordLedger('# old shared rules\n');
    const report = syncManagedFiles(configDir, [file], true);
    expect(readFileSync(file.target, 'utf8')).toBe('# revised shared rules\n');
    expect(report.items[0]).toMatchObject({ state: 'in_sync', changed: true });
    expect(readdirSync(configDir).sort()).toEqual(['CLAUDE.md', LEDGER_FILE]);
  });
});

describe('owner actions during a concurrent write', () => {
  it('reset keeps a write that lands after the checks and refuses as changed', () => {
    writeFileSync(file.target, '# edited in the account\n');
    race.before = () => writeFileSync(file.target, '# memory written by Claude just now\n');
    expect(() => resetManagedFile(configDir, file)).toThrow(
      expect.objectContaining({ reason: 'changed' }) as Error,
    );
    expect(readFileSync(file.target, 'utf8')).toBe('# memory written by Claude just now\n');
    expect(readdirSync(configDir)).toEqual(['CLAUDE.md']);
  });

  it('adopt keeps an owner edit of the shared file that lands meanwhile', () => {
    writeFileSync(file.target, '# edited in the account\n');
    race.before = () => writeFileSync(file.source, '# owner edit just now\n');
    expect(() => adoptManagedFile(configDir, file)).toThrow(SharedItemRefusal);
    expect(readFileSync(file.source, 'utf8')).toBe('# owner edit just now\n');
    expect(readdirSync(sharedDir)).toEqual(['CLAUDE.md']);
    expect(readdirSync(configDir)).toEqual(['CLAUDE.md']);
  });

  it('reset and adopt abort on a corrupt ledger without writing', () => {
    writeFileSync(file.target, '# edited in the account\n');
    writeFileSync(join(configDir, LEDGER_FILE), '{ not json');
    expect(() => resetManagedFile(configDir, file)).toThrow(/not a valid JSON object/);
    expect(() => adoptManagedFile(configDir, file)).toThrow(/not a valid JSON object/);
    expect(readFileSync(file.target, 'utf8')).toBe('# edited in the account\n');
    expect(readFileSync(file.source, 'utf8')).toBe('# revised shared rules\n');
  });
});

describe('owner actions whose ledger write fails after the file was replaced', () => {
  /** Another writer changes the ledger during every attempt, so the write gives up. */
  function contendLedger(): void {
    let n = 0;
    race.ledgerTemp = () => {
      n += 1;
      writeFileSync(join(configDir, LEDGER_FILE), JSON.stringify({ version: 1, files: {}, n }));
    };
  }

  it('reset reports the copy it wrote instead of a refusal', () => {
    writeFileSync(file.target, '# edited in the account\n');
    contendLedger();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(resetManagedFile(configDir, file)).toEqual({
        category: 'claude_md',
        name: 'CLAUDE.md',
        state: 'in_sync',
        changed: true,
      });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(LEDGER_FILE));
    } finally {
      warn.mockRestore();
    }
    expect(readFileSync(file.target, 'utf8')).toBe('# revised shared rules\n');
  });

  it('adopt reports the shared file it wrote instead of a refusal', () => {
    writeFileSync(file.target, '# edited in the account\n');
    contendLedger();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(adoptManagedFile(configDir, file)).toMatchObject({ state: 'in_sync' });
    } finally {
      warn.mockRestore();
    }
    expect(readFileSync(file.source, 'utf8')).toBe('# edited in the account\n');
  });
});
