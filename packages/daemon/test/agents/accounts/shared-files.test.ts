import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LEDGER_FILE,
  SharedItemRefusal,
  adoptManagedFile,
  listManagedFolder,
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
  /** Throws for a directory listing whose path ends with this suffix. */
  unreadable: null as null | string,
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
  const readdirSync = ((path: Parameters<typeof actual.readdirSync>[0], ...rest: unknown[]) => {
    if (race.unreadable !== null && String(path).endsWith(race.unreadable)) {
      throw Object.assign(new Error(`EACCES: permission denied, scandir '${String(path)}'`), {
        code: 'EACCES',
      });
    }
    return (actual.readdirSync as (...args: unknown[]) => unknown)(path, ...rest);
  }) as typeof actual.readdirSync;
  return {
    ...actual,
    default: { ...actual, renameSync, linkSync, openSync, readdirSync },
    renameSync,
    linkSync,
    openSync,
    readdirSync,
  };
});

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

let configDir: string;
let sharedDir: string;
let file: ManagedFile;

beforeEach(() => {
  race.before = null;
  race.ledgerTemp = null;
  race.unreadable = null;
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
      expect.objectContaining({ category: 'claude_md', state: 'local_change', changed: false }),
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

describe('removing an account copy during a concurrent write', () => {
  const agent = (): ManagedFile => ({
    category: 'agents',
    name: 'agents/reviewer.md',
    source: join(sharedDir, 'agents', 'reviewer.md'),
    target: join(configDir, 'agents', 'reviewer.md'),
    removable: true,
  });

  beforeEach(() => {
    mkdirSync(join(configDir, 'agents'));
    writeFileSync(agent().target, '# reviewer\n');
    writeFileSync(
      join(configDir, LEDGER_FILE),
      JSON.stringify({
        version: 1,
        files: { 'agents/reviewer.md': sha256('# reviewer\n') },
        written: ['agents/reviewer.md'],
      }),
    );
  });

  it('keeps an edit that lands after the checks and reports it as extra', () => {
    race.before = () => writeFileSync(agent().target, '# reviewer, edited just now\n');
    const report = syncManagedFiles(configDir, [agent()], true);
    expect(readFileSync(agent().target, 'utf8')).toBe('# reviewer, edited just now\n');
    expect(report.items).toEqual([
      expect.objectContaining({ category: 'agents', state: 'extra', changed: false }),
    ]);
    expect(readdirSync(join(configDir, 'agents'))).toEqual(['reviewer.md']);
    const ledger = JSON.parse(readFileSync(join(configDir, LEDGER_FILE), 'utf8')) as {
      files: Record<string, string>;
    };
    expect(ledger.files['agents/reviewer.md']).toBe(sha256('# reviewer\n'));
  });

  it('removes a copy nobody touched and drops its ledger entry', () => {
    const report = syncManagedFiles(configDir, [agent()], true);
    expect(readdirSync(join(configDir, 'agents'))).toEqual([]);
    expect(report.items[0]).toMatchObject({ state: 'in_sync', changed: true });
    const ledger = JSON.parse(readFileSync(join(configDir, LEDGER_FILE), 'utf8')) as {
      files: Record<string, string>;
      written: string[];
    };
    expect(ledger.files).toEqual({});
    expect(ledger.written).toEqual([]);
  });

  it('never removes a copy that is not removable', () => {
    const kept = { ...agent(), removable: false };
    const report = syncManagedFiles(configDir, [kept], true);
    expect(readFileSync(kept.target, 'utf8')).toBe('# reviewer\n');
    expect(report.items[0]).toMatchObject({ state: 'extra', changed: false });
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

describe('owner actions against the digests the owner reviewed', () => {
  const SHARED = '# revised shared rules\n';
  const REVIEWED = '# edited in the account\n';
  const NEWER = '# memory Claude wrote after the owner looked\n';

  it('reset refuses when the account copy is no longer the one reviewed', () => {
    writeFileSync(file.target, NEWER);
    expect(() => resetManagedFile(configDir, file, { account: sha256(REVIEWED) })).toThrow(
      expect.objectContaining({ reason: 'changed' }) as Error,
    );
    expect(readFileSync(file.target, 'utf8')).toBe(NEWER);
    expect(readdirSync(configDir)).toEqual(['CLAUDE.md']);
  });

  it('reset refuses when the shared file is no longer the one reviewed', () => {
    writeFileSync(file.target, REVIEWED);
    expect(() => resetManagedFile(configDir, file, { shared: sha256('# older\n') })).toThrow(
      SharedItemRefusal,
    );
    expect(readFileSync(file.target, 'utf8')).toBe(REVIEWED);
  });

  it('reset treats a reviewed absent copy as null', () => {
    expect(() => resetManagedFile(configDir, file, { account: sha256(REVIEWED) })).toThrow(
      SharedItemRefusal,
    );
    expect(resetManagedFile(configDir, file, { account: null })).toMatchObject({
      changed: true,
      account_sha256: sha256(SHARED),
    });
  });

  it('adopt refuses when the account copy is no longer the one reviewed', () => {
    writeFileSync(file.target, NEWER);
    expect(() => adoptManagedFile(configDir, file, { account: sha256(REVIEWED) })).toThrow(
      expect.objectContaining({ reason: 'changed' }) as Error,
    );
    expect(readFileSync(file.source, 'utf8')).toBe(SHARED);
  });

  it('adopt refuses when the shared file is no longer the one reviewed', () => {
    writeFileSync(file.target, REVIEWED);
    expect(() => adoptManagedFile(configDir, file, { shared: sha256('# older\n') })).toThrow(
      SharedItemRefusal,
    );
    expect(readFileSync(file.source, 'utf8')).toBe(SHARED);
  });

  it('acts when both digests match and reports the digests it left in place', () => {
    writeFileSync(file.target, REVIEWED);
    const expected = { account: sha256(REVIEWED), shared: sha256(SHARED) };
    expect(adoptManagedFile(configDir, file, expected)).toEqual({
      category: 'claude_md',
      name: 'CLAUDE.md',
      state: 'in_sync',
      changed: false,
      account_sha256: sha256(REVIEWED),
      shared_sha256: sha256(REVIEWED),
    });
    expect(readFileSync(file.source, 'utf8')).toBe(REVIEWED);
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
      expect(resetManagedFile(configDir, file)).toMatchObject({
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

describe('removing only copies Puddle wrote', () => {
  const REVIEWER = '# reviewer\n';
  const agents = () => listManagedFolder('agents', 'agents', sharedDir, configDir);
  const target = () => join(configDir, 'agents', 'reviewer.md');
  const source = () => join(sharedDir, 'agents', 'reviewer.md');

  beforeEach(() => {
    mkdirSync(join(configDir, 'agents'));
    mkdirSync(join(sharedDir, 'agents'));
  });

  it('keeps an identical copy the account already had when the shared file goes', () => {
    writeFileSync(target(), REVIEWER);
    writeFileSync(source(), REVIEWER);
    expect(syncManagedFiles(configDir, agents(), true).items[0]).toMatchObject({
      state: 'in_sync',
      changed: false,
    });
    rmSync(source());
    const report = syncManagedFiles(configDir, agents(), true);
    expect(readFileSync(target(), 'utf8')).toBe(REVIEWER);
    expect(report.items).toEqual([expect.objectContaining({ state: 'extra', changed: false })]);
  });

  it('keeps the account copy that was made the shared version when the shared file goes', () => {
    writeFileSync(target(), REVIEWER);
    const origin = agents()[0];
    if (!origin) throw new Error('expected the account file to be listed');
    adoptManagedFile(configDir, origin);
    expect(readFileSync(source(), 'utf8')).toBe(REVIEWER);
    rmSync(source());
    syncManagedFiles(configDir, agents(), true);
    expect(readFileSync(target(), 'utf8')).toBe(REVIEWER);
  });

  it('still removes a copy it wrote', () => {
    writeFileSync(source(), REVIEWER);
    syncManagedFiles(configDir, agents(), true);
    expect(readFileSync(target(), 'utf8')).toBe(REVIEWER);
    rmSync(source());
    expect(syncManagedFiles(configDir, agents(), true).items[0]).toMatchObject({
      state: 'in_sync',
      changed: true,
    });
    expect(readdirSync(join(configDir, 'agents'))).toEqual([]);
  });

  it('still removes a copy "Use shared" wrote', () => {
    writeFileSync(source(), REVIEWER);
    writeFileSync(target(), '# edited in the account\n');
    const item = agents()[0];
    if (!item) throw new Error('expected the file to be listed');
    resetManagedFile(configDir, item);
    rmSync(source());
    syncManagedFiles(configDir, agents(), true);
    expect(readdirSync(join(configDir, 'agents'))).toEqual([]);
  });

  it('forgets a copy it wrote once the account copy is changed to the next shared version', () => {
    writeFileSync(source(), REVIEWER);
    syncManagedFiles(configDir, agents(), true);
    // The owner edits the shared file and copies the same text into the account by hand.
    writeFileSync(source(), '# reviewer, revised\n');
    writeFileSync(target(), '# reviewer, revised\n');
    syncManagedFiles(configDir, agents(), true);
    rmSync(source());
    syncManagedFiles(configDir, agents(), true);
    expect(readFileSync(target(), 'utf8')).toBe('# reviewer, revised\n');
  });
});

describe('a ledger entry whose files are gone on both sides', () => {
  const REVIEWER = '# reviewer\n';
  const agents = () => listManagedFolder('agents', 'agents', sharedDir, configDir);
  const target = () => join(configDir, 'agents', 'reviewer.md');
  const source = () => join(sharedDir, 'agents', 'reviewer.md');

  it('is dropped, so a copy restored later is never removed', () => {
    mkdirSync(join(sharedDir, 'agents'));
    writeFileSync(source(), REVIEWER);
    syncManagedFiles(configDir, agents(), true);
    rmSync(source());
    rmSync(target());
    expect(syncManagedFiles(configDir, agents(), true).items).toEqual([]);
    const ledger = JSON.parse(readFileSync(join(configDir, LEDGER_FILE), 'utf8')) as {
      files: Record<string, string>;
    };
    expect(ledger.files).toEqual({});
    // The user restores the file from a backup.
    writeFileSync(target(), REVIEWER);
    const report = syncManagedFiles(configDir, agents(), true);
    expect(readFileSync(target(), 'utf8')).toBe(REVIEWER);
    expect(report.items).toEqual([expect.objectContaining({ state: 'extra' })]);
  });

  it('is kept when only inspecting', () => {
    mkdirSync(join(sharedDir, 'agents'));
    writeFileSync(source(), REVIEWER);
    syncManagedFiles(configDir, agents(), true);
    rmSync(source());
    rmSync(target());
    expect(syncManagedFiles(configDir, agents(), false).items).toEqual([]);
    const ledger = JSON.parse(readFileSync(join(configDir, LEDGER_FILE), 'utf8')) as {
      files: Record<string, string>;
    };
    expect(Object.keys(ledger.files)).toEqual(['agents/reviewer.md']);
  });
});

describe('an unreadable managed folder', () => {
  it('is one conflict item and leaves CLAUDE.md to sync', () => {
    mkdirSync(join(configDir, 'agents'));
    race.unreadable = join('account', 'agents');
    const files = [file, ...listManagedFolder('agents', 'agents', sharedDir, configDir)];
    const report = syncManagedFiles(configDir, files, true);
    expect(report.items).toEqual([
      expect.objectContaining({ category: 'claude_md', state: 'in_sync', changed: true }),
      expect.objectContaining({ category: 'agents', name: 'agents/', state: 'conflict' }),
    ]);
    expect(readFileSync(file.target, 'utf8')).toBe('# revised shared rules\n');
  });
});
