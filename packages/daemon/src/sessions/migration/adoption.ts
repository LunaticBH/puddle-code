import type { Account } from '@puddle/shared';
import { ApiError } from '../../http/errors.js';
import type { ConversationShare, ShareSession } from '../conversation-share.js';

/**
 * The waits between a switch's adoption attempts on Windows, after the stop:
 * 4.5 s in all. An antivirus scanner or indexer may hold the store a moment
 * after the agent exits. The attempts never copy a store.
 */
export const ADOPTION_RETRY_DELAYS_MS: readonly number[] = [200, 400, 800, 1600, 1500];

type Share = Pick<ConversationShare, 'adoptIfNeeded' | 'adoptInto' | 'probeLinks'>;

/**
 * Before anything stops, on Windows: refuses when the session's account or the
 * target cannot hold a junction to the shared store, so a switch never stops a
 * session whose conversation the target could not see. A busy probe passes:
 * the attempts after the stop may still link.
 */
export async function assertStoreLinkable(
  share: Share,
  session: ShareSession,
  target: Account,
  platform: NodeJS.Platform,
): Promise<void> {
  if (platform !== 'win32') return;
  let outcome;
  try {
    outcome = await share.probeLinks(session, target);
  } catch {
    outcome = 'unlinkable';
  }
  if (outcome === 'unlinkable')
    throw ApiError.conflict(
      'migration_unsupported',
      'Puddle cannot link this conversation into the other account on this host, so nothing was stopped.',
    );
}

/**
 * After the stop: adopts the conversation into the shared store. Off Windows
 * that is one pass, as before. On Windows a busy store is tried again after
 * each wait in `ADOPTION_RETRY_DELAYS_MS`. `recheck` runs after every attempt
 * and wait, and throws when the switch may not go on. Whether the target sees
 * the conversation stays the caller's question.
 */
export async function adoptForSwitch(
  share: Share,
  session: ShareSession,
  target: Account,
  platform: NodeJS.Platform,
  recheck: () => void,
  sleep: (ms: number) => Promise<void>,
): Promise<void> {
  if (platform !== 'win32') {
    try {
      await share.adoptIfNeeded(session);
    } catch {
      /* Availability below remains authoritative. */
    }
    recheck();
    return;
  }
  for (const delay of [...ADOPTION_RETRY_DELAYS_MS, null]) {
    let outcome;
    try {
      outcome = await share.adoptInto(session, target);
    } catch {
      outcome = null;
    }
    recheck();
    if (outcome !== 'busy' || delay === null) return;
    await sleep(delay);
    recheck();
  }
}

export const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
