import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Account, Session, SessionStatus } from '@puddle/shared';
import type { AgentAdapter, FolderTrustHooks } from '../../../src/agents/adapter.js';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { withAccountProbe } from '../../../src/agents/accounts/probes.js';
import {
  carryFolderTrust,
  folderTrustOutlook,
  OWN_FOLDER_TRUST_MAX_BYTES,
  ownFolderTrust,
  type FolderTrustDeps,
} from '../../../src/sessions/migration/folder-trust.js';
import { temporaryDirs } from '../../../../shared/test/helpers/temporary-dirs.js';

/**
 * The core half of the folder trust carry (SPEC §5, "Folder trust"): it
 * decides whether the target account may be busy, checks that both folders are
 * Puddle's, and calls the adapter only then. The adapter's file handling has
 * its own tests (`agents/claude-code/folder-trust.test.ts`).
 */

const FOLDER = '/work/puddle-core-trust/repo';

function account(id: number, configDir: string): Account {
  return {
    id,
    profile_id: 'default',
    agent_type: 'claude-code',
    label: `account-${id}`,
    config_dir: configDir,
    skip_permissions_default: false,
    logged_in: true,
    created_at: '2026-01-01T00:00:00Z',
  };
}

const dirs = temporaryDirs();

afterEach(() => {
  vi.restoreAllMocks();
  dirs.removeAll();
});

function fixture(hooks: Partial<FolderTrustHooks> = {}) {
  const root = dirs.make('puddle-migration-trust-');
  const profilesDir = join(root, 'profiles');
  const accounts = join(profilesDir, 'default', 'accounts', 'claude-code');
  const source = account(1, join(accounts, 'a'));
  const target = account(2, join(accounts, 'b'));
  mkdirSync(source.config_dir, { recursive: true, mode: 0o700 });
  mkdirSync(target.config_dir, { recursive: true, mode: 0o700 });
  const read = vi.fn<FolderTrustHooks['read']>((acct) =>
    acct.config_dir === source.config_dir ? 'accepted' : 'not_accepted',
  );
  const carry = vi.fn<FolderTrustHooks['carry']>(() => 'carried');
  const adapter = {
    ...claudeCode,
    folderTrust: { read, carry, ...hooks },
  } as AgentAdapter;
  const live: { account_id: number }[] = [];
  const rows: Pick<Session, 'id' | 'account_id' | 'status'>[] = [];
  const deps: FolderTrustDeps = {
    paths: { profilesDir },
    sessions: {
      listByStatus: (statuses: SessionStatus[]) =>
        rows.filter((row) => statuses.includes(row.status)) as Session[],
    },
    runtimes: { live: () => live as never },
  };
  return { root, deps, adapter, source, target, read, carry, live, rows };
}

describe('folderTrustOutlook', () => {
  it('is null for an agent without the question', () => {
    const f = fixture();
    const adapter = { ...claudeCode, folderTrust: undefined } as AgentAdapter;
    expect(folderTrustOutlook(f.deps, adapter, f.source, f.target, FOLDER)).toBeNull();
  });

  it('is trusted when the target already accepted the folder, without reading the source', () => {
    const f = fixture();
    f.read.mockReturnValue('accepted');
    expect(folderTrustOutlook(f.deps, f.adapter, f.source, f.target, FOLDER)).toBe('trusted');
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(f.read).toHaveBeenCalledWith(f.target, FOLDER);
  });

  it('is carried when the source accepted and the target is idle, and writes nothing', () => {
    const f = fixture();
    expect(folderTrustOutlook(f.deps, f.adapter, f.source, f.target, FOLDER)).toBe('carried');
    expect(f.carry).not.toHaveBeenCalled();
  });

  it.each([
    ['the source did not accept', 'not_accepted'],
    ['the source cannot be read', 'unreadable'],
  ] as const)('asks when %s', (_name, sourceRead) => {
    const f = fixture();
    f.read.mockImplementation((acct) =>
      acct.config_dir === f.source.config_dir ? sourceRead : 'not_accepted',
    );
    expect(folderTrustOutlook(f.deps, f.adapter, f.source, f.target, FOLDER)).toBe('asks');
  });

  it('asks when the target cannot be read, whatever the source says', () => {
    const f = fixture();
    f.read.mockImplementation((acct) =>
      acct.config_dir === f.source.config_dir ? 'accepted' : 'unreadable',
    );
    expect(folderTrustOutlook(f.deps, f.adapter, f.source, f.target, FOLDER)).toBe('asks');
  });

  it('asks when a read throws', () => {
    const f = fixture();
    f.read.mockImplementation(() => {
      throw new Error('boom');
    });
    expect(folderTrustOutlook(f.deps, f.adapter, f.source, f.target, FOLDER)).toBe('asks');
  });
});

describe('carryFolderTrust', () => {
  it('carries when the source accepted and the target is idle', () => {
    const f = fixture();
    expect(carryFolderTrust(f.deps, f.adapter, f.source, f.target, FOLDER)).toBe('carried');
    expect(f.carry).toHaveBeenCalledOnce();
    expect(f.carry).toHaveBeenCalledWith(f.source, f.target, FOLDER);
  });

  it.each([
    ['a live runtime owner', (f: ReturnType<typeof fixture>) => f.live.push({ account_id: 2 })],
    [
      'a session row in a live status',
      (f: ReturnType<typeof fixture>) =>
        f.rows.push({ id: 'other', account_id: 2, status: 'waiting_input' }),
    ],
  ])('writes nothing while the target has %s, and asks', (_name, busy) => {
    const f = fixture();
    busy(f);
    expect(carryFolderTrust(f.deps, f.adapter, f.source, f.target, FOLDER)).toBe('asks');
    expect(folderTrustOutlook(f.deps, f.adapter, f.source, f.target, FOLDER)).toBe('asks');
    expect(f.carry).not.toHaveBeenCalled();
  });

  it('writes nothing while Puddle runs its own agent process in the target', async () => {
    const f = fixture();
    let release!: () => void;
    const probe = withAccountProbe(
      f.target.config_dir,
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    try {
      expect(carryFolderTrust(f.deps, f.adapter, f.source, f.target, FOLDER)).toBe('asks');
      expect(f.carry).not.toHaveBeenCalled();
    } finally {
      release();
      await probe;
    }
  });

  it('still says trusted for a busy target that already accepted the folder', () => {
    const f = fixture();
    f.live.push({ account_id: 2 });
    f.read.mockReturnValue('accepted');
    expect(carryFolderTrust(f.deps, f.adapter, f.source, f.target, FOLDER)).toBe('trusted');
    expect(f.carry).not.toHaveBeenCalled();
  });

  it('leaves other accounts and other sessions out of the busy test', () => {
    const f = fixture();
    f.live.push({ account_id: 1 });
    f.rows.push({ id: 'mine', account_id: 2, status: 'exited' });
    expect(carryFolderTrust(f.deps, f.adapter, f.source, f.target, FOLDER)).toBe('carried');
  });

  it.each([
    ['already', 'trusted'],
    ['source_not_accepted', 'asks'],
    ['source_unreadable', 'asks'],
    ['target_unreadable', 'asks'],
  ] as const)('reads the adapter answer %s as %s', (answer, outlook) => {
    const f = fixture();
    f.carry.mockReturnValue(answer);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(carryFolderTrust(f.deps, f.adapter, f.source, f.target, FOLDER)).toBe(outlook);
    // A refusal is logged by its kind and the account ids, never a path or file content.
    for (const [line] of warn.mock.calls) {
      expect(String(line)).not.toContain(FOLDER);
      expect(String(line)).not.toContain(f.root);
    }
  });

  it('asks and logs only the error kind when the carry throws', () => {
    const f = fixture();
    f.carry.mockImplementation(() => {
      throw new Error(`secret ${f.target.config_dir}`);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(carryFolderTrust(f.deps, f.adapter, f.source, f.target, FOLDER)).toBe('asks');
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]![0])).not.toContain('secret');
  });

  it('never calls the adapter for a folder outside the profiles tree', () => {
    const f = fixture();
    const outside = account(3, join(f.root, 'outside'));
    mkdirSync(outside.config_dir, { mode: 0o700 });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(carryFolderTrust(f.deps, f.adapter, f.source, outside, FOLDER)).toBe('asks');
    expect(carryFolderTrust(f.deps, f.adapter, outside, f.target, FOLDER)).toBe('asks');
    expect(folderTrustOutlook(f.deps, f.adapter, f.source, outside, FOLDER)).toBe('asks');
    expect(f.carry).not.toHaveBeenCalled();
    expect(f.read).not.toHaveBeenCalled();
  });

  it('carries with the real Claude adapter between two Puddle-owned accounts', () => {
    const f = fixture();
    const key = process.platform === 'win32' ? 'C:/Work/Puddle-Core-Trust/Repo' : FOLDER;
    const folder = process.platform === 'win32' ? 'C:\\Work\\Puddle-Core-Trust\\Repo' : FOLDER;
    writeFileSync(
      join(f.source.config_dir, '.claude.json'),
      JSON.stringify({ projects: { [key]: { hasTrustDialogAccepted: true } } }),
    );
    writeFileSync(
      join(f.target.config_dir, '.claude.json'),
      JSON.stringify({ hasCompletedOnboarding: true }),
    );
    expect(folderTrustOutlook(f.deps, claudeCode, f.source, f.target, folder)).toBe('carried');
    expect(carryFolderTrust(f.deps, claudeCode, f.source, f.target, folder)).toBe('carried');
    expect(JSON.parse(readFileSync(join(f.target.config_dir, '.claude.json'), 'utf8'))).toEqual({
      hasCompletedOnboarding: true,
      projects: { [key]: { hasTrustDialogAccepted: true } },
    });
    expect(folderTrustOutlook(f.deps, claudeCode, f.source, f.target, folder)).toBe('trusted');
  });
});

describe('ownFolderTrust (memory and history M16a)', () => {
  function withWithin(answer: ReturnType<NonNullable<FolderTrustHooks['readWithin']>>) {
    const readWithin = vi.fn<NonNullable<FolderTrustHooks['readWithin']>>(() => answer);
    return { f: fixture({ readWithin }), readWithin };
  }

  it('reads 4 MiB at most', () => {
    expect(OWN_FOLDER_TRUST_MAX_BYTES).toBe(4 * 1024 * 1024);
  });

  it('maps each answer of the capped read, through one call and no other hook', () => {
    const cases = [
      ['accepted', { state: 'trusted' }],
      ['not_accepted', { state: 'asks' }],
      ['too_large', { state: 'unknown', reason: 'too_large' }],
      ['unreadable', { state: 'unknown', reason: 'unreadable' }],
    ] as const;
    for (const [answer, outlook] of cases) {
      const { f, readWithin } = withWithin(answer);
      expect(ownFolderTrust(f.deps, f.adapter, f.target, FOLDER), answer).toEqual(outlook);
      expect(readWithin).toHaveBeenCalledTimes(1);
      expect(readWithin).toHaveBeenCalledWith(f.target, FOLDER, 4 * 1024 * 1024);
      expect(f.read).not.toHaveBeenCalled();
      expect(f.carry).not.toHaveBeenCalled();
    }
  });

  it('answers unknown unreadable when the capped read throws', () => {
    const readWithin = vi.fn<NonNullable<FolderTrustHooks['readWithin']>>(() => {
      throw new Error('boom');
    });
    const f = fixture({ readWithin });
    expect(ownFolderTrust(f.deps, f.adapter, f.target, FOLDER)).toEqual({
      state: 'unknown',
      reason: 'unreadable',
    });
  });

  it('answers unknown no_hooks without hooks or without the capped read', () => {
    const f = fixture();
    const none = { ...claudeCode, folderTrust: undefined } as AgentAdapter;
    expect(ownFolderTrust(f.deps, none, f.target, FOLDER)).toEqual({
      state: 'unknown',
      reason: 'no_hooks',
    });
    expect(ownFolderTrust(f.deps, f.adapter, f.target, FOLDER)).toEqual({
      state: 'unknown',
      reason: 'no_hooks',
    });
    expect(f.read).not.toHaveBeenCalled();
  });

  it('reads nothing of a config folder outside the profiles tree', () => {
    const { f, readWithin } = withWithin('accepted');
    const outside = account(3, join(f.root, 'outside'));
    mkdirSync(outside.config_dir, { mode: 0o700 });
    expect(ownFolderTrust(f.deps, f.adapter, outside, FOLDER)).toEqual({
      state: 'unknown',
      reason: 'not_owned',
    });
    expect(readWithin).not.toHaveBeenCalled();
  });

  it('answers the same while the account has a live session', () => {
    const { f } = withWithin('not_accepted');
    f.live.push({ account_id: f.target.id });
    f.rows.push({ id: 's1', account_id: f.target.id, status: 'running' });
    expect(ownFolderTrust(f.deps, f.adapter, f.target, FOLDER)).toEqual({ state: 'asks' });
  });

  it('reads the real Claude record of the root for a folder not made yet, and writes nothing', () => {
    const f = fixture();
    const root = join(f.root, 'chats');
    const file = join(f.target.config_dir, '.claude.json');
    writeFileSync(file, JSON.stringify({ projects: { [root]: { hasTrustDialogAccepted: true } } }));
    const before = { bytes: readFileSync(file), mtime: statSync(file).mtimeMs };
    expect(ownFolderTrust(f.deps, claudeCode, f.target, join(root, 'not-made-yet'))).toEqual({
      state: 'trusted',
    });
    expect(readFileSync(file).equals(before.bytes)).toBe(true);
    expect(statSync(file).mtimeMs).toBe(before.mtime);

    // Past 4 MiB and under the 16 MiB the launch's own read allows.
    writeFileSync(
      file,
      JSON.stringify({
        projects: { [root]: { hasTrustDialogAccepted: true } },
        pad: 'x'.repeat(5 * 1024 * 1024),
      }),
    );
    expect(ownFolderTrust(f.deps, claudeCode, f.target, join(root, 'not-made-yet'))).toEqual({
      state: 'unknown',
      reason: 'too_large',
    });
    expect(folderTrustOutlook(f.deps, claudeCode, f.source, f.target, root)).toBe('trusted');
  });
});
