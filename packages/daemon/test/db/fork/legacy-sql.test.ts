import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS } from '../../../src/db/migrations/index.js';
import { FORK_MIGRATIONS, FORK_SCHEMA_VERSION } from '../../../src/db/fork/migrations/index.js';
import { LEGACY_BASE, LEGACY_CEILING } from '../../../src/db/fork/counters.js';
import { LEGACY_MARKERS } from '../../../src/db/fork/tracks.js';

/**
 * Plan 1.8: fork entry n restates the old single-counter migration 52 + n with
 * byte-identical SQL, so the bridge stays proven on the schema it restates.
 * The digests were taken from the old files 053 to 067 before they moved.
 */
const OLD: ReadonlyArray<readonly [number, string, string]> = [
  [53, 'runtime-limits', 'd8bd38560595109fc92093fb4aee4599640b2e0f0945b53a1933292fd3c74e1f'],
  [54, 'auto-continue', '6e8bd4f74eb4245e8b7bf785710412c366dc8d640a9791dd89b9b7896d342fdd'],
  [
    55,
    'session-launch-options',
    'db2087d1705b1ccf149b3ebc9b465a9515d3e12d7cff82c6e88ebeefe79d2eca',
  ],
  [56, 'project-kind', '2bc05050c959f483ea43d843fc9f8e100f7f4d72913a42b2a518635d015fbdbd'],
  [57, 'continue-pending', '63d4ce9f756a9ce2e3f4b2baa43917257da3dade318b613729a6ace49ba640b8'],
  [
    58,
    'auto-continue-redecisions',
    'b612f3b8862116447abf5b0d68774124432553ce6af95bf612b866b94fffbfa1',
  ],
  [59, 'session-unattended', '25a3a2eb1dba2bfbee9d24956d71c106b3ee02954dccf01e76e553bf3f2a57c1'],
  [60, 'huddle-completed-stop', '9771a861834b36c1bb19f34f8599d09c2a2402ca7642df39504134d8784f087a'],
  [61, 'peer-links', 'e045c106761a7a27e51c798982ace1ef91c4a124188f75303afe3460d3eceb27'],
  [62, 'peer-settings', 'f97fc7d76a323712ff3167ece6502391cc21eaa512677919a95bb14897b65319'],
  [
    63,
    'runtime-launch-origins',
    'b07cf1bc4d59d2a6c8fd48447408bd7e2b1dbc98a0873348ef45adee005b17ed',
  ],
  [64, 'peer-turns', '2dba4413b78b002366670bf938b837ec080c3859edb6a72f0e82dfe6268ce4ab'],
  [65, 'peer-cancel-requests', '027620748c52eb4c4e2a58113626ab0f46870a4e78d2835fc7f672239c30b04d'],
  [66, 'peer-turn-reasons', '34bc48d863d4f06afc2c05ff11e5bb4bb83ceb5272c1cfc108c4176fab9e3f85'],
  [67, 'peer-moves', '1a9ca958e1d8e11a0b34bd034217a87f4df1347c3ceb4e82206bdc279f819dab'],
];

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

describe('the fork track', () => {
  it('restates the old migrations 053 to 067 byte for byte', () => {
    expect(LEGACY_CEILING - LEGACY_BASE).toBe(OLD.length);
    for (const [old, name, digest] of OLD) {
      const entry = FORK_MIGRATIONS[old - LEGACY_BASE - 1]!;
      expect({ version: entry.version, name: entry.name, sql: sha256(entry.sql) }).toEqual({
        version: old - LEGACY_BASE,
        name,
        sql: digest,
      });
    }
  });

  it('is numbered 1 upwards with no gap, ending at FORK_SCHEMA_VERSION', () => {
    expect(FORK_MIGRATIONS.map((m) => m.version)).toEqual(
      Array.from({ length: FORK_MIGRATIONS.length }, (_, i) => i + 1),
    );
    expect(FORK_SCHEMA_VERSION).toBe(FORK_MIGRATIONS.length);
  });

  it('has one legacy marker for each old migration, in order', () => {
    expect(LEGACY_MARKERS.map((marker) => marker.migration)).toEqual(OLD.map(([old]) => old));
  });

  it('keeps upstream base list untouched above the shared base', () => {
    expect(MIGRATIONS.some((m) => FORK_MIGRATIONS.some((f) => f.name === m.name))).toBe(false);
  });
});

describe('the counters', () => {
  it('are never written by a migration of the other track', () => {
    for (const m of MIGRATIONS) expect(m.sql).not.toMatch(/application_id/i);
    for (const m of FORK_MIGRATIONS) {
      expect(m.sql).not.toMatch(/user_version/i);
      expect(m.sql).not.toMatch(/application_id/i);
    }
  });
});
