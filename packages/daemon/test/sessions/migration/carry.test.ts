import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Account } from '@puddle/shared';
import type { AgentAdapter } from '../../../src/agents/adapter.js';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { carryAccountState } from '../../../src/sessions/migration/carry.js';
import { temporaryDirs } from '../../../../shared/test/helpers/temporary-dirs.js';

const REF = '0f1e2d3c-4b5a-4968-8776-655443322110';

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

function fixture() {
  const root = dirs.make('puddle-migration-carry-');
  const profilesDir = join(root, 'profiles');
  const accounts = join(profilesDir, 'default', 'accounts', 'claude-code');
  const source = account(1, join(accounts, 'a'));
  const target = account(2, join(accounts, 'b'));
  mkdirSync(join(source.config_dir, 'tasks', REF), { recursive: true });
  mkdirSync(target.config_dir, { recursive: true });
  writeFileSync(join(source.config_dir, 'tasks', REF, '1.json'), '{"id":"1"}');
  return { root, paths: { profilesDir }, source, target };
}

afterEach(() => {
  vi.restoreAllMocks();
  dirs.removeAll();
});

describe('carryAccountState', () => {
  it('returns null for an agent without the hook', () => {
    const f = fixture();
    const adapter = { ...claudeCode, carryAccountState: undefined } as AgentAdapter;
    expect(carryAccountState(f.paths, adapter, REF, f.source, f.target)).toBeNull();
  });

  it("copies the session's task list between two Puddle-owned accounts", () => {
    const f = fixture();
    const result = carryAccountState(f.paths, claudeCode, REF, f.source, f.target);
    expect(result).toMatchObject({ incomplete: false, carry: { copied: 1 } });
    expect(readdirSync(join(f.target.config_dir, 'tasks', REF))).toEqual(['1.json']);
  });

  it('never calls the hook for a folder outside the profiles tree', () => {
    const f = fixture();
    const outside = join(f.root, 'outside');
    mkdirSync(outside);
    const hook = vi.fn(claudeCode.carryAccountState!);
    const adapter = { ...claudeCode, carryAccountState: hook };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const [source, target] of [
      [f.source, account(2, outside)],
      [account(1, outside), f.target],
    ] as const) {
      expect(carryAccountState(f.paths, adapter, REF, source, target)).toEqual({
        carry: null,
        incomplete: true,
      });
    }
    expect(hook).not.toHaveBeenCalled();
    expect(readdirSync(outside)).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('reports a throwing hook as incomplete and logs its kind, never its message', () => {
    const f = fixture();
    const adapter = {
      ...claudeCode,
      carryAccountState: () => {
        throw new Error('secret file content');
      },
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(carryAccountState(f.paths, adapter, REF, f.source, f.target)).toEqual({
      carry: null,
      incomplete: true,
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('Error');
    expect(String(warn.mock.calls[0]![0])).not.toContain('secret');
  });

  it('reports a list it skipped as incomplete', () => {
    const f = fixture();
    mkdirSync(join(f.target.config_dir, 'tasks', REF), { recursive: true });
    writeFileSync(join(f.target.config_dir, 'tasks', REF, '7.json'), '{"id":"7"}');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = carryAccountState(f.paths, claudeCode, REF, f.source, f.target);
    expect(result).toMatchObject({ incomplete: true, carry: { copied: 0, skipped: 1 } });
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
