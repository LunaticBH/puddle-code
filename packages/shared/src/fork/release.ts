import { forkReleaseCapabilitiesSchema } from '../installation/fork-capabilities.js';
import { peerProtocol, type PeerProtocol } from './protocol.js';

/**
 * A host release's protocol as two counters, read from its release metadata without running
 * it (docs/roadmap/fork-protocol-counter.md 5.1). `host` is its `HOST_CAPABILITIES.json` and
 * `forkText` the text of `FORK_CAPABILITIES.json` beside it, or null when there is none.
 *
 * - No fork file: a pre-merge fork build or an official build, read by the legacy rule (D5).
 * - A fork file for the same release that states `protocol.fork`: that counter.
 * - A fork file for the same release without it: the legacy rule.
 * - A malformed fork file, or one for another release (the selection changed between the
 *   two reads): fork 0, so no fork feature is offered from it.
 */
export function releasePeerProtocol(
  host: { version: string; application: { major: number; minor: number } },
  forkText: string | null,
): PeerProtocol {
  const legacy = peerProtocol(host.version, host.application);
  if (forkText === null) return legacy;
  let parsed: ReturnType<typeof forkReleaseCapabilitiesSchema.safeParse>;
  try {
    parsed = forkReleaseCapabilitiesSchema.safeParse(JSON.parse(forkText));
  } catch {
    return { ...legacy, fork: 0 };
  }
  if (!parsed.success || parsed.data.version !== host.version) return { ...legacy, fork: 0 };
  const fork = parsed.data.protocol?.fork;
  return fork === undefined ? legacy : peerProtocol(host.version, { ...host.application, fork });
}
