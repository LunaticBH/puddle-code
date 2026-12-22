/**
 * Each limit the owner may set (roadmap 3.6), as `whoami` sends it and the
 * live guide prints it: `{limit}` with null when unset, plus `left` only for a
 * set limit that is counted here. The ten-minute start window counts the
 * caller's own starts from the stored rows, as a start does (X12). The open
 * and daily asks are counted from `peer_turns` (X13). The deadline maximum is
 * not a count, so it never sends `left`.
 */
import { PEER_LIMIT_KEYS, type PeerLimitState, type PeerWhoamiResponse } from '@puddle/shared';
import type { PeerLinkStore } from '../db/stores/peer-links.js';
import type { ProfileStore } from '../db/stores/profiles.js';

const TEN_MINUTES_MS = 10 * 60 * 1000;

export interface PeerLimitDeps {
  profiles: Pick<ProfileStore, 'getSettings'>;
  links: Pick<
    PeerLinkStore,
    'startsInLastDay' | 'movesInLastDay' | 'liveChildren' | 'liveInProfile' | 'startsByCallerSince'
  >;
  /** The ask counts (X13). Absent: the ask limits send no `left`. */
  asks?: {
    openCount(callerSessionId: string): number;
    asksToday(rootSessionId: string, at: Date): number;
  };
}

export interface PeerPosition {
  readonly root_session_id: string;
  readonly depth: number;
}

export function peerLimitStates(
  deps: PeerLimitDeps,
  input: { profileId: string; sessionId: string; position: PeerPosition; at: Date },
): PeerWhoamiResponse['limits'] {
  const settings = deps.profiles.getSettings(input.profileId).peerLimits;
  const { position, at } = input;
  const used: Partial<Record<(typeof PEER_LIMIT_KEYS)[number], () => number>> = {
    maxDepth: () => position.depth,
    maxChildren: () => deps.links.liveChildren(input.sessionId, input.profileId),
    maxLive: () => deps.links.liveInProfile(input.profileId),
    maxStartsPerDay: () => deps.links.startsInLastDay(position.root_session_id, at),
    maxStartsPer10Min: () =>
      deps.links.startsByCallerSince(input.sessionId, new Date(at.getTime() - TEN_MINUTES_MS))
        .count,
    maxMovesPerDay: () => deps.links.movesInLastDay(position.root_session_id, at),
    ...(deps.asks
      ? {
          maxOpenAsks: () => deps.asks!.openCount(input.sessionId),
          maxAsksPerDay: () => deps.asks!.asksToday(position.root_session_id, at),
        }
      : {}),
  };
  return Object.fromEntries(
    PEER_LIMIT_KEYS.map((key): [string, PeerLimitState] => {
      const limit = settings[key] ?? null;
      const count = used[key];
      return [
        key,
        limit === null || !count ? { limit } : { limit, left: Math.max(0, limit - count()) },
      ];
    }),
  ) as PeerWhoamiResponse['limits'];
}
