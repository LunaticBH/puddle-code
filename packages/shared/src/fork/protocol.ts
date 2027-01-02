import { PROTOCOL_VERSION } from '../protocol.js';
import { isForkCounter, legacyPeerProtocol } from './legacy.js';

/**
 * The fork protocol counter (docs/roadmap/fork-protocol-counter.md). The application minor
 * means official features only. Fork features follow this separate monotonic counter, which
 * never resets. Fork n is what application 28.n meant for n from 47 to 120, and 121 is the
 * introduction of the counter itself. Fork-only wire changes bump this, never
 * `PROTOCOL_VERSION`.
 */
export const FORK_PROTOCOL_VERSION = 121;

/** A fork feature floor: the fork counter that introduced it. */
export interface ForkFeature {
  readonly fork: number;
}

/**
 * A peer's protocol after normalisation: `minor` is its official minor and `fork` its fork
 * counter, 0 for official builds. Only `peerProtocol` and `readPeerVersion` make one from a
 * reported protocol, so a fork gate cannot be fed a raw wire value.
 */
export interface PeerProtocol {
  readonly major: number;
  readonly minor: number;
  readonly fork: number;
}

/** This build as a peer. */
export const SELF_PROTOCOL: PeerProtocol = Object.freeze({
  major: PROTOCOL_VERSION.major,
  minor: PROTOCOL_VERSION.minor,
  fork: FORK_PROTOCOL_VERSION,
});

/**
 * A reported protocol as two counters. An explicit fork counter wins and keeps the reported
 * minor, so normalising twice changes nothing. Without one the legacy rule reads it by its
 * release version (D5).
 */
export function peerProtocol(
  version: string | undefined,
  reported: { major: number; minor: number; fork?: number },
): PeerProtocol {
  if (isForkCounter(reported.fork))
    return { major: reported.major, minor: reported.minor, fork: reported.fork };
  return legacyPeerProtocol(version, reported);
}

/** A version response with its protocol normalised, every other field kept. */
export function readPeerVersion<
  T extends { version: string; protocol: { major: number; minor: number; fork?: number } },
>(response: T): Omit<T, 'protocol'> & { protocol: PeerProtocol } {
  return { ...response, protocol: peerProtocol(response.version, response.protocol) };
}

/** A version response as a normalising reader returns it. */
export type PeerVersionResponse<T extends { version: string } = { version: string }> = Omit<
  T,
  'protocol'
> & { protocol: PeerProtocol };

/** A fork floor needs the client's application major and a fork counter at or above it (D6). */
export function supportsForkFeature(
  peer: PeerProtocol | null | undefined,
  floor: ForkFeature,
  client: PeerProtocol = SELF_PROTOCOL,
): boolean {
  return peer != null && peer.major === client.major && peer.fork >= floor.fork;
}

/** This daemon's version response, reporting both counters. */
export function daemonVersionResponse(version: string): {
  version: string;
  protocol: PeerProtocol;
} {
  return { version, protocol: { ...SELF_PROTOCOL } };
}
