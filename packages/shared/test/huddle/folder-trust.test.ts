import { describe, expect, it } from 'vitest';
import {
  HUDDLE_FOLDER_TRUST_FEATURE,
  huddleFolderTrustRefusalSchema,
  supportsForkFeature,
  SELF_PROTOCOL,
} from '../../src/index.js';

import { forkPeer } from '../helpers/version.js';
describe('huddle folder trust refusal (fork 99)', () => {
  it('names the feature floor', () => {
    expect(HUDDLE_FOLDER_TRUST_FEATURE).toEqual({ fork: 99 });
    expect(supportsForkFeature(SELF_PROTOCOL, HUDDLE_FOLDER_TRUST_FEATURE)).toBe(true);
    expect(supportsForkFeature(forkPeer(98), HUDDLE_FOLDER_TRUST_FEATURE)).toBe(false);
  });

  it('reads the details of 409 huddle_folder_trust_required', () => {
    for (const reason of ['no_source', 'busy'] as const)
      expect(huddleFolderTrustRefusalSchema.parse({ reason, account_id: 3 })).toEqual({
        reason,
        account_id: 3,
      });
    for (const bad of [
      { reason: 'other', account_id: 3 },
      { reason: 'busy' },
      { reason: 'busy', account_id: 0 },
      { reason: 'busy', account_id: 1.5 },
    ])
      expect(huddleFolderTrustRefusalSchema.safeParse(bad).success).toBe(false);
  });

  it('lets a later version add a detail', () => {
    expect(
      huddleFolderTrustRefusalSchema.parse({ reason: 'busy', account_id: 2, later: true }),
    ).toEqual({ reason: 'busy', account_id: 2 });
  });
});
