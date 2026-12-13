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
const MOVED = '11111111-1111-4111-8111-111111111111';
const STAYED = '22222222-2222-4222-8222-222222222222';
const UNKNOWN = '33333333-3333-4333-8333-333333333333';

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
    const forA = usageAttribution(A, runs).file(MOVED, true);
    const forB = usageAttribution(B, runs).file(MOVED, true);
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
    const accounts = [A, B, C].map((id) => usageAttribution(id, runs).file(MOVED, true));
    for (let time = 0; time <= 700; time += 25) {
      const credits = accounts.map((file) => creditAt(file, time));
      expect(credits.filter((credit) => credit === 'own').length).toBeLessThanOrEqual(1);
      // A record nobody owns is shared by the accounts that may have written it.
      if (!credits.includes('own')) expect(credits).toContain('shared');
    }
  });

  it('gives a conversation that never moved wholly to its account, without reading times', () => {
    expect(usageAttribution(A, runs).file(STAYED, true)).toEqual({ whole: 'own', key: 'own' });
    expect(usageAttribution(B, runs).file(STAYED, true)).toEqual({ whole: 'other', key: 'other' });
    // Its own private copy too: the file's place does not change whose it is.
    expect(usageAttribution(A, runs).file(STAYED, false)).toEqual({ whole: 'own', key: 'own' });
  });

  it('skips a moved conversation for an account that never ran it', () => {
    expect(usageAttribution(C, runs).file(MOVED, true)).toEqual({ whole: 'other', key: 'other' });
  });

  it('counts a conversation Puddle never ran as the account’s own in its own folder, shared through a link', () => {
    for (const id of [A, B]) {
      expect(usageAttribution(id, runs).file(UNKNOWN, false)).toEqual({ whole: 'own', key: 'own' });
      expect(usageAttribution(id, runs).file(UNKNOWN, true)).toEqual({
        whole: 'shared',
        key: 'shared',
      });
      // A file whose name is no conversation id is never a known conversation.
      expect(usageAttribution(id, runs).file(null, true)).toEqual({
        whole: 'shared',
        key: 'shared',
      });
      expect(usageAttribution(id, runs).file(null, false)).toEqual({ whole: 'own', key: 'own' });
    }
  });

  it('shares a record without a time between the accounts that ran the conversation', () => {
    expect(creditAt(usageAttribution(A, runs).file(MOVED, true), null)).toBe('shared');
    expect(creditAt(usageAttribution(B, runs).file(MOVED, true), Number.NaN)).toBe('shared');
    expect(creditAt(usageAttribution(C, runs).file(MOVED, true), null)).toBe('other');
  });

  it('places records outside every run by the runs beside them', () => {
    // Before Puddle first ran it: the first account, as for a conversation that never moved.
    expect([...writersAt(movedRuns, 50)]).toEqual([A]);
    // Between two runs of different accounts nothing should write: shared by both.
    expect([...writersAt(movedRuns, 250)].sort()).toEqual([A, B]);
    // Between two runs of one account: that account.
    const twice: AccountRun[] = [
      { account: B, from: 0, until: 10 },
      { account: A, from: 20, until: 30 },
      { account: A, from: 40, until: 50 },
    ];
    expect([...writersAt(twice, 35)]).toEqual([A]);
    // After the last run ended: its account.
    expect([...writersAt(twice, 99)]).toEqual([A]);
  });

  it('shares a record written while runs of two accounts held the conversation', () => {
    const overlap: AccountRun[] = [
      { account: A, from: 0, until: 100 },
      { account: B, from: 50, until: null },
    ];
    const map = new Map([[MOVED, overlap]]);
    expect(creditAt(usageAttribution(A, map).file(MOVED, true), 75)).toBe('shared');
    expect(creditAt(usageAttribution(B, map).file(MOVED, true), 75)).toBe('shared');
    expect(creditAt(usageAttribution(A, map).file(MOVED, true), 25)).toBe('own');
    expect(creditAt(usageAttribution(B, map).file(MOVED, true), 150)).toBe('own');
  });

  it('keys a moved conversation by its runs, so a scan reads it again only when they change', () => {
    const first = usageAttribution(A, runs).file(MOVED, true);
    const again = usageAttribution(A, new Map(runs)).file(MOVED, true);
    expect(first.key).toBe(again.key);
    const ended = new Map(runs);
    ended.set(MOVED, [...movedRuns.slice(0, 2), { account: A, from: 500, until: 800 }]);
    expect(usageAttribution(A, ended).file(MOVED, true).key).not.toBe(first.key);
  });
});
