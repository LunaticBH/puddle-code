import { describe, expect, it } from 'vitest';
import type { AgentAdapter } from '../../../src/agents/adapter.js';
import {
  capacityOf,
  modelFamilyOf,
  sessionCapacity,
  windowsFor,
} from '../../../src/agents/accounts/account-checks.js';

/**
 * The shared capacity rule per model (K19). The adapter here is a stand-in
 * whose families are plain words, so the core is seen to know none of them.
 */

const scoped = {
  usageScopes: {
    modelFamily: (model: string) => (['red', 'blue'].includes(model) ? model : null),
    windowFamily: (key: string) => (key.startsWith('week-') ? key.slice(5) : null),
    limitFamily: () => null,
    familyLabel: (family: string) => family.toUpperCase(),
  },
} as unknown as AgentAdapter;
const plain = {} as AgentAdapter;

const live = [{ key: 'five_hour', used_percentage: 30, resets_at: null }];
const probed = [
  { key: 'session', label: 'session', used_percentage: 10, resets: null },
  { key: 'week-red', label: 'week (Red)', used_percentage: 100, resets: null },
  { key: 'week-blue', label: 'week (Blue)', used_percentage: 60, resets: null },
];

describe('capacity per model', () => {
  it('counts every window from both sources without a model', () => {
    expect(capacityOf(live, probed)).toEqual({ maxUsed: 100, remaining: 0, source: 'both' });
    expect(capacityOf(live, probed, windowsFor(scoped, null))).toEqual({
      maxUsed: 100,
      remaining: 0,
      source: 'both',
    });
  });

  it('counts the windows of every model and those of the session model only', () => {
    expect(capacityOf(live, probed, windowsFor(scoped, 'blue'))).toEqual({
      maxUsed: 60,
      remaining: 40,
      source: 'both',
    });
    expect(capacityOf(null, probed, windowsFor(scoped, 'red'))).toMatchObject({ remaining: 0 });
  });

  it('names only the sources whose windows counted', () => {
    const redOnly = [{ key: 'week-red', label: 'week (Red)', used_percentage: 5, resets: null }];
    expect(capacityOf(live, redOnly, windowsFor(scoped, 'blue'))).toEqual({
      maxUsed: 30,
      remaining: 70,
      source: 'live_report',
    });
    expect(capacityOf(null, redOnly, windowsFor(scoped, 'blue'))).toBeNull();
  });

  it('counts every window for an adapter without scopes', () => {
    expect(capacityOf(null, probed, windowsFor(plain, 'blue'))).toMatchObject({ remaining: 0 });
    expect(modelFamilyOf(plain, 'blue')).toBeNull();
  });

  it('reads the family of a stored model, and none without one', () => {
    expect(modelFamilyOf(scoped, 'blue')).toBe('blue');
    expect(modelFamilyOf(scoped, 'green')).toBeNull();
    expect(modelFamilyOf(scoped, null)).toBeNull();
    expect(modelFamilyOf(scoped, undefined)).toBeNull();
  });

  it('counts a window whose scope cannot be read, and reads no family that throws', () => {
    const throwing = {
      usageScopes: {
        modelFamily: () => {
          throw new Error('no');
        },
        windowFamily: () => {
          throw new Error('no');
        },
        limitFamily: () => null,
        familyLabel: (family: string) => family,
      },
    } as unknown as AgentAdapter;
    expect(capacityOf(null, probed, windowsFor(throwing, 'blue'))).toMatchObject({ remaining: 0 });
    expect(modelFamilyOf(throwing, 'blue')).toBeNull();
  });

  it('knows no capacity from the live report alone where windows can hold one model (K19 review)', () => {
    // Model windows come from the usage reader only: without its answer a full
    // one would go uncounted, whichever family the session runs.
    for (const family of ['red', 'blue', null])
      expect(sessionCapacity(scoped, live, null, windowsFor(scoped, family))).toBeNull();
    expect(sessionCapacity(scoped, live, probed, windowsFor(scoped, 'blue'))).toEqual(
      capacityOf(live, probed, windowsFor(scoped, 'blue')),
    );
    // Without scopes every window holds every model, so the live report still answers.
    expect(sessionCapacity(plain, live, null, windowsFor(plain, 'blue'))).toEqual({
      maxUsed: 30,
      remaining: 70,
      source: 'live_report',
    });
  });
});
