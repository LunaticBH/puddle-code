import { describe, expect, it } from 'vitest';
import type { AccountRun, FileCredit, UsageCredit } from '../../../src/agents/adapter.js';
import { usageAttribution, writersAt } from '../../../src/agents/accounts/usage-attribution.js';

/**
 * Which account a conversation's records are counted for (K18). The evidence is
 * Puddle's own record of the runtime owners that held each conversation: the
 * account each ran under and when. Every account of a profile reads the same
 * shared transcripts, so the rule must give each record one owner whoever asks.
 */

const A = 1;
const B = 2;
const C = 3;
/** The profile's accounts of the agent. */
const PROFILE = [A, B, C];
const MOVED = '11111111-1111-4111-8111-111111111111';
const STAYED = '22222222-2222-4222-8222-222222222222';
const UNKNOWN = '33333333-3333-4333-8333-333333333333';
const FORK = '44444444-4444-4444-8444-444444444444';

/** a ran 100..200, b 300..400, a again from 500 and still running. */
const movedRuns: AccountRun[] = [
  { account: A, from: 100, until: 200 },
  { account: B, from: 300, until: 400 },
  { account: A, from: 500, until: null },
];
const runs = new Map<string, AccountRun[]>([
  [MOVED, movedRuns],
  [STAYED, [{ account: A, from: 100, until: 900 }]],
]);

function creditAt(file: FileCredit, time: number | null): UsageCredit {
  return 'whole' in file ? file.whole : file.at(time);
}

describe('usage attribution (K18)', () => {
  it('credits each record of a conversation that moved a to b to a once, to the account that ran then', () => {
    const forA = usageAttribution(A, runs, PROFILE).file(MOVED, true);
    const forB = usageAttribution(B, runs, PROFILE).file(MOVED, true);
    const times = [150, 200, 350, 400, 600, 10_000];
    expect(times.map((time) => creditAt(forA, time))).toEqual([
      'own',
      'own',
      'other',
      'other',
      'own',
      'own',
    ]);
    expect(times.map((time) => creditAt(forB, time))).toEqual([
      'other',
      'other',
      'own',
      'own',
      'other',
      'other',
    ]);
  });

  it('never makes one record two accounts’ own', () => {
    const accounts = PROFILE.map((id) => usageAttribution(id, runs, PROFILE).file(MOVED, true));
    for (let time = 0; time <= 700; time += 25) {
      const credits = accounts.map((file) => creditAt(file, time));
      expect(credits.filter((credit) => credit === 'own').length).toBeLessThanOrEqual(1);
      // A record nobody owns is shared by the accounts that may have written it.
      if (!credits.includes('own')) expect(credits).toContain('shared');
    }
  });

  it('credits a conversation that never moved to its account, whole when no other account exists', () => {
    // Its account's only: no time is read at all.
    expect(usageAttribution(A, runs, [A]).file(STAYED, true)).toEqual({ whole: 'own', key: 'own' });
    // With another account, every record its owner held and every record without a time.
    const forA = usageAttribution(A, runs, PROFILE).file(STAYED, true);
    expect([100, 500, 900, null].map((time) => creditAt(forA, time))).toEqual([
      'own',
      'own',
      'own',
      'own',
    ]);
    // Its own private copy too: the file's place does not change whose it is.
    expect(creditAt(usageAttribution(A, runs, PROFILE).file(STAYED, false), 500)).toBe('own');
    // Another account skips it without reading.
    expect(usageAttribution(B, runs, PROFILE).file(STAYED, true)).toEqual({
      whole: 'other',
      key: 'other',
    });
  });

  it('skips a moved conversation for an account that never ran it', () => {
    expect(usageAttribution(C, runs, PROFILE).file(MOVED, true)).toEqual({
      whole: 'other',
      key: 'other',
    });
  });

  it('counts a conversation Puddle never ran as the account’s own in its own folder, shared through a link', () => {
    for (const id of [A, B]) {
      const rule = usageAttribution(id, runs, PROFILE);
      expect(rule.file(UNKNOWN, false)).toEqual({ whole: 'own', key: 'own' });
      expect(rule.file(UNKNOWN, true)).toEqual({ whole: 'shared', key: 'shared' });
      // A file whose name is no conversation id is never a known conversation.
      expect(rule.file(null, true)).toEqual({ whole: 'shared', key: 'shared' });
      expect(rule.file(null, false)).toEqual({ whole: 'own', key: 'own' });
    }
  });

  it('shares nothing for a profile’s only account: nobody else could have answered', () => {
    const alone = usageAttribution(A, runs, [A]);
    expect(alone.file(UNKNOWN, true)).toEqual({ whole: 'own', key: 'own' });
    expect(alone.file(null, true)).toEqual({ whole: 'own', key: 'own' });
    // Runs of an account since deleted still say who answered those turns.
    const moved = alone.file(MOVED, true);
    expect([150, 250, 350, 600, null].map((time) => creditAt(moved, time))).toEqual([
      'own',
      'own',
      'other',
      'own',
      'own',
    ]);
    // An empty or unknown list never makes an account the only one.
    expect(usageAttribution(A, runs, []).file(UNKNOWN, true)).toEqual({
      whole: 'shared',
      key: 'shared',
    });
  });

  it('shares a record without a time between the accounts that ran the conversation', () => {
    expect(creditAt(usageAttribution(A, runs, PROFILE).file(MOVED, true), null)).toBe('shared');
    expect(creditAt(usageAttribution(B, runs, PROFILE).file(MOVED, true), Number.NaN)).toBe(
      'shared',
    );
    expect(creditAt(usageAttribution(C, runs, PROFILE).file(MOVED, true), null)).toBe('other');
  });

  it('places no record that no run held at its time, and shares it', () => {
    // No owner held the conversation: before the first run, between runs, after the last.
    const twice: AccountRun[] = [
      { account: B, from: 0, until: 10 },
      { account: A, from: 20, until: 30 },
      { account: A, from: 40, until: 50 },
    ];
    for (const time of [-5, 15, 35, 99]) expect(writersAt(twice, time)).toBeNull();
    expect([...writersAt(twice, 25)!]).toEqual([A]);
    const map = new Map([[MOVED, twice]]);
    for (const time of [-5, 15, 35, 99]) {
      expect(creditAt(usageAttribution(A, map, PROFILE).file(MOVED, true), time)).toBe('shared');
      expect(creditAt(usageAttribution(B, map, PROFILE).file(MOVED, true), time)).toBe('shared');
      expect(creditAt(usageAttribution(C, map, PROFILE).file(MOVED, true), time)).toBe('other');
    }
  });

  it('never gives imported turns from before the first run to the account that ran first', () => {
    // a's imported history, then the conversation ran on b (t 100..200) and moved to a (300..).
    const imported = new Map([
      [
        MOVED,
        [
          { account: B, from: 100, until: 200 },
          { account: A, from: 300, until: null },
        ],
      ],
    ]);
    const forA = usageAttribution(A, imported, PROFILE).file(MOVED, true);
    const forB = usageAttribution(B, imported, PROFILE).file(MOVED, true);
    expect(creditAt(forA, 50)).toBe('shared');
    expect(creditAt(forB, 50)).toBe('shared');
  });

  it('shares a fork’s copied turns instead of making them the own of the account that forked', () => {
    // a ran the parent only. b ran the fork only, from 300, and its file starts with
    // copies of the parent's turns that keep their old times.
    const forked = new Map([
      [MOVED, [{ account: A, from: 100, until: 200 }]],
      [FORK, [{ account: B, from: 300, until: null }]],
    ]);
    const parentForA = usageAttribution(A, forked, PROFILE).file(MOVED, true);
    const forkForA = usageAttribution(A, forked, PROFILE).file(FORK, true);
    const forkForB = usageAttribution(B, forked, PROFILE).file(FORK, true);
    // The parent's turn at 150 is a's own there, its copy in the fork shared, never b's own.
    expect(creditAt(parentForA, 150)).toBe('own');
    expect(creditAt(forkForB, 150)).toBe('shared');
    expect(forkForA).toEqual({ whole: 'other', key: 'other' });
    // b's own turns in the fork stay its own.
    expect(creditAt(forkForB, 350)).toBe('own');
  });

  it('shares a record written while runs of two accounts held the conversation', () => {
    const overlap: AccountRun[] = [
      { account: A, from: 0, until: 100 },
      { account: B, from: 50, until: null },
    ];
    const map = new Map([[MOVED, overlap]]);
    expect(creditAt(usageAttribution(A, map, PROFILE).file(MOVED, true), 75)).toBe('shared');
    expect(creditAt(usageAttribution(B, map, PROFILE).file(MOVED, true), 75)).toBe('shared');
    expect(creditAt(usageAttribution(A, map, PROFILE).file(MOVED, true), 25)).toBe('own');
    expect(creditAt(usageAttribution(B, map, PROFILE).file(MOVED, true), 150)).toBe('own');
  });

  it('keys a moved conversation by its runs and the other accounts, so a scan reads it again only when they change', () => {
    const first = usageAttribution(A, runs, PROFILE).file(MOVED, true);
    const again = usageAttribution(A, new Map(runs), [C, B, A]).file(MOVED, true);
    expect(first.key).toBe(again.key);
    const ended = new Map(runs);
    ended.set(MOVED, [...movedRuns.slice(0, 2), { account: A, from: 500, until: 800 }]);
    expect(usageAttribution(A, ended, PROFILE).file(MOVED, true).key).not.toBe(first.key);
    // The other accounts going away changes what may be shared.
    expect(usageAttribution(A, runs, [A]).file(MOVED, true).key).not.toBe(first.key);
  });
});
