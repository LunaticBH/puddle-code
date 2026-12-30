import type { HostReleaseCapabilities, HostStageReceipt } from '@puddle/shared';
import {
  readInstalledForkCapabilities,
  readStageForkCapabilities,
} from '@puddle/shared/node/host-control';
import { releaseCeiling, type ReleaseCeiling } from './compare.js';

/**
 * A release's database ceiling from its passive metadata (docs/roadmap/upstream-merge.md
 * 1.6): `FORK_CAPABILITIES.json` when present, else the single field of
 * `HOST_CAPABILITIES.json`. Malformed or mismatched fork metadata throws, so it
 * is never read as support.
 */
export async function installedReleaseCeiling(
  root: string,
  host: HostReleaseCapabilities,
): Promise<ReleaseCeiling | null> {
  return releaseCeiling(host, await readInstalledForkCapabilities(root, host));
}

/** The same ceiling for a staged daemon, read from its exact verified generation. */
export async function stagedReleaseCeiling(
  home: string,
  stage: HostStageReceipt,
  host: HostReleaseCapabilities,
): Promise<ReleaseCeiling | null> {
  return releaseCeiling(host, await readStageForkCapabilities(home, stage));
}
