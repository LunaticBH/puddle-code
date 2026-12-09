import { useEffect, useMemo, useReducer, useRef } from 'react';
import {
  updateClientSettings,
  useClientSettings,
  type ClientSettings,
} from '../../lib/settings/client-settings';
import { effectiveSyncEntry, useLocalSync, usePutLocalSync } from '../../lib/settings/local-sync';
import {
  useCreateScratchpad,
  usePatchProfile,
  usePatchProfileSettings,
  useProfileSettings,
  useProfiles,
  useScratchpad,
} from '../../lib/queries/queries';
import {
  applyImport,
  collectExport,
  type SyncSinks,
  type SyncSources,
} from '../../lib/settings/settings-sync-manifest';
import {
  applyTheme,
  onThemeChange,
  storedPreference,
  type ThemePreference,
} from '../../lib/appearance/theme';
import { useCurrentProfileId } from '../profile/profile-store';
import { localSyncPass } from './local-sync-pass';
import {
  holdRefused,
  patchSkippingRefused,
  type HeldField,
} from '../../lib/settings/host-refusals';

/**
 * The "Sync locally" engine (SPEC §11), mounted once per window. While the
 * current profile's entry in the machine-shared store is enabled, this keeps
 * the two in step, both ways, restricted to the entry's selected groups:
 *
 *  - store changed (another window wrote it; refetched on focus) → apply it
 *    here through the same `applyImport` path as a paste-import — scratchpad
 *    entries merge additively, never overriding;
 *  - local sources changed → collect and PUT, so other windows pick it up.
 *
 * Loop discipline: the import pass runs first and remembers what it applied;
 * the export pass is skipped while the import's own patches are still in
 * flight (their refetch delivers fresh sources, after which collect equals
 * the store and nothing writes).
 */
export function useLocalSyncEngine(): void {
  const profileId = useCurrentProfileId();
  const profile = useProfiles().data?.find((p) => p.id === profileId);
  const settings = useProfileSettings(profileId ?? undefined);
  // No project param → exactly the profile-scoped entries (the only ones that sync).
  const scratchpad = useScratchpad(profileId ?? undefined, undefined);
  const client = useClientSettings();
  const sync = useLocalSync();
  const put = usePutLocalSync();
  const patchSettings = usePatchProfileSettings(profileId ?? '');
  const patchProfile = usePatchProfile();
  const createScratchpad = useCreateScratchpad();

  // Theme changes bypass react state (a module store) — subscribe explicitly.
  const [themeTick, bumpTheme] = useReducer((n: number) => n + 1, 0);
  useEffect(() => onThemeChange(() => bumpTheme()), []);

  /** JSON of the store doc this window last applied (or itself wrote). */
  const lastAppliedRef = useRef<string | null>(null);
  /** Synced values this host refused since that import (see host-refusals.ts). */
  const heldRef = useRef<HeldField[]>([]);
  useEffect(() => {
    lastAppliedRef.current = null; // a different profile starts from scratch
    heldRef.current = [];
  }, [profile?.name]);

  const store = sync.data?.available === true ? sync.data.file : undefined;
  const settingsData = settings.data;
  const scratchpadData = scratchpad.data;
  const ready =
    profile !== undefined &&
    profileId !== null &&
    settingsData !== undefined &&
    scratchpadData !== undefined &&
    store !== undefined;
  // Default-enabled when the store has no entry yet (sync locally is on by
  // default): the first export pass persists the entry. Kept while the store
  // and profile are, so a render with nothing new runs no pass.
  const profileName = profile?.name;
  const entry = useMemo(
    () => (profileName !== undefined && store ? effectiveSyncEntry(store, profileName) : undefined),
    [store, profileName],
  );
  // A pass skipped while busy must run when the work ends, so this stays an
  // input of the effect. Its changes render only the component that draws
  // nothing (ShellSync), never the shell.
  const busy =
    patchSettings.isPending ||
    patchProfile.isPending ||
    createScratchpad.isPending ||
    put.isPending ||
    settings.isFetching ||
    scratchpad.isFetching;
  // The mutations' functions keep their identity, their result objects do not.
  const writes = useRef({
    patchSettings: patchSettings.mutate,
    patchProfile: patchProfile.mutate,
    createScratchpad: createScratchpad.mutate,
    put: put.mutate,
  });
  writes.current = {
    patchSettings: patchSettings.mutate,
    patchProfile: patchProfile.mutate,
    createScratchpad: createScratchpad.mutate,
    put: put.mutate,
  };

  useEffect(() => {
    void themeTick; // re-runs the passes after a theme change (module store, no react state)
    if (!ready || !entry) return;
    const sources: SyncSources = {
      client: client as unknown as Record<string, unknown>,
      theme: storedPreference(),
      profileSettings: settingsData as Record<string, unknown>,
      profile: profile as unknown as Record<string, unknown>,
      scratchpad: scratchpadData,
    };
    const sinks: SyncSinks = {
      setClient: (p) => updateClientSettings(p as Partial<ClientSettings>),
      setTheme: (v) => {
        if (typeof v === 'string') applyTheme(v as ThemePreference);
      },
      // A key this host refuses for itself (a continue message its Windows
      // launch cannot carry) never drops the other keys: they are sent again
      // without it, and the store keeps its value on export.
      patchProfileSettings: (p) =>
        patchSkippingRefused(
          (patch, onError) => writes.current.patchSettings(patch, { onError }),
          p,
          (key) => {
            heldRef.current = [
              ...heldRef.current.filter((h) => h.key !== key),
              { key, incoming: p[key], local: sources.profileSettings[key] },
            ];
          },
        ),
      patchProfileColumns: (p) => writes.current.patchProfile({ id: profileId, ...p }),
      createScratchpad: (entries) => {
        for (const e of entries) {
          writes.current.createScratchpad({
            profile_id: profileId,
            scope: 'profile',
            title: e.title ?? undefined,
            body: e.body,
            tags: e.tags,
            agent_type: e.agent_type ?? undefined,
          });
        }
      },
    };

    const incoming = JSON.stringify(entry.doc);
    let doc: ReturnType<typeof collectExport> | undefined;
    const pass = localSyncPass(
      { ready, enabled: entry.enabled, busy, incoming, lastApplied: lastAppliedRef.current },
      () => {
        doc = holdRefused(
          collectExport(entry.groups, sources),
          heldRef.current,
          sources.profileSettings,
        );
        return JSON.stringify(doc);
      },
    );
    if (pass === 'import') {
      // The store holds something this window hasn't applied yet.
      lastAppliedRef.current = incoming;
      heldRef.current = []; // a new store document: what it refuses is found again
      applyImport(entry.doc, sinks, sources, entry.groups);
      return; // the patches' refetch re-runs this effect with fresh sources
    }
    if (pass === 'export' && doc !== undefined) {
      // Local state drifted from the store — mirror it out.
      lastAppliedRef.current = JSON.stringify(doc);
      writes.current.put({
        profile: profile.name,
        entry: { ...entry, doc, updatedAt: new Date().toISOString() },
      });
    }
  }, [themeTick, ready, entry, busy, client, settingsData, profile, profileId, scratchpadData]);
}
