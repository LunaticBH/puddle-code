import { describe, expect, it, vi } from 'vitest';
import {
  SYNC_GROUPS,
  applyImport,
  collectExport,
  type SyncSinks,
  type SyncSources,
} from '../../src/lib/settings/settings-sync-manifest';
import { effectiveSyncEntry } from '../../src/lib/settings/local-sync';

/**
 * The peer agent switch and limits (application 28.105, roadmap peer agents X7)
 * act on this host's accounts, so they stay host-local as `autoContinue` does:
 * the settings export, the paste import and the machine-local sync mirror all
 * run through the manifest, and none of them may carry or apply either key.
 */
const HOST_LOCAL = ['peerControl', 'peerLimits'] as const;

const local: SyncSources = {
  client: { uiFontSize: 15 },
  theme: 'dark',
  profileSettings: {
    peerControl: true,
    peerLimits: { maxDepth: 2, maxOpenAsks: 4, neverSkip: true },
    autoContinue: true,
    historySkill: true,
    captureSessionEnv: false,
  },
  profile: { branch_prefix: 'me/' },
  scratchpad: [],
};

function sinks(): SyncSinks & { settings: Record<string, unknown>[] } {
  const settings: Record<string, unknown>[] = [];
  return {
    settings,
    setClient: vi.fn(),
    setTheme: vi.fn(),
    patchProfileSettings: (patch) => settings.push(patch),
    patchProfileColumns: vi.fn(),
    createScratchpad: vi.fn(),
  };
}

const groups = SYNC_GROUPS.map((group) => group.id);

/** A sync document that names both keys in every group, as a tampered or newer one could. */
const injected = Object.fromEntries(
  groups.map((id) => [
    id,
    { peerControl: false, peerLimits: { maxDepth: 1 }, historySkill: false },
  ]),
);

describe('peer settings stay host-local', () => {
  it('lists neither key in any sync group', () => {
    for (const group of SYNC_GROUPS)
      for (const field of group.fields)
        expect(HOST_LOCAL as readonly string[], `${group.id}.${field.key}`).not.toContain(
          field.key,
        );
  });

  it('exports neither key, from every group', () => {
    const exported = collectExport(groups, local);
    const text = JSON.stringify(exported);
    for (const key of HOST_LOCAL) expect(text).not.toContain(key);
    // The synced neighbour still travels, so the export did run.
    expect(exported.sessions).toMatchObject({ historySkill: true, captureSessionEnv: false });
  });

  it('applies neither key from a pasted import', () => {
    const sink = sinks();
    applyImport(injected, sink, local);
    expect(sink.settings.length).toBeGreaterThan(0);
    for (const patch of sink.settings)
      for (const key of HOST_LOCAL) expect(patch, key).not.toHaveProperty(key);
    expect(sink.settings.at(-1)).toMatchObject({ historySkill: false });
  });

  it('neither mirrors nor applies them through the machine-local sync', () => {
    // The mirror stores what collectExport makes for its checklist, and applies
    // a peer's entry through applyImport with that checklist.
    const entry = effectiveSyncEntry({ version: 1, profiles: {} }, 'default');
    const mirrored = collectExport(entry.groups, local);
    for (const key of HOST_LOCAL) expect(JSON.stringify(mirrored)).not.toContain(key);
    const sink = sinks();
    applyImport(injected, sink, local, entry.groups);
    for (const patch of sink.settings)
      for (const key of HOST_LOCAL) expect(patch, key).not.toHaveProperty(key);
  });
});
