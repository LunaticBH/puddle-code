/**
 * One pass of the "Sync locally" engine (SPEC §11), as a pure decision. The engine runs it when
 * its inputs change, from a component that draws nothing (roadmap responsiveness L4), so a read
 * of the window's queries no longer renders the shell. The decision is the one the engine made
 * inline before: wait while not ready, disabled or busy, import a store document this window has
 * not applied, then export local state that drifted from the store.
 */
import { describe, expect, it, vi } from 'vitest';
import { localSyncPass } from '../../src/features/shell/local-sync-pass';

const base = {
  ready: true,
  enabled: true,
  busy: false,
  incoming: '{"a":1}',
  lastApplied: '{"a":1}' as string | null,
};

describe('localSyncPass', () => {
  it('waits until ready, enabled and not busy, without collecting', () => {
    const collect = vi.fn(() => '{"a":2}');
    expect(localSyncPass({ ...base, ready: false }, collect)).toBe('wait');
    expect(localSyncPass({ ...base, enabled: false }, collect)).toBe('wait');
    expect(localSyncPass({ ...base, busy: true }, collect)).toBe('wait');
    expect(collect).not.toHaveBeenCalled();
  });

  it('imports a store document this window has not applied, before any export', () => {
    const collect = vi.fn(() => '{"a":2}');
    expect(localSyncPass({ ...base, lastApplied: null }, collect)).toBe('import');
    expect(localSyncPass({ ...base, lastApplied: '{"a":0}' }, collect)).toBe('import');
    expect(collect).not.toHaveBeenCalled();
  });

  it('exports local state that drifted from the store, and nothing when it matches', () => {
    expect(localSyncPass(base, () => '{"a":2}')).toBe('export');
    expect(localSyncPass(base, () => '{"a":1}')).toBe('idle');
  });
});
