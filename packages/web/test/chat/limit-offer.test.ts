import { describe, expect, it } from 'vitest';
import type { Account, Session } from '@puddle/shared';
import {
  CONTINUE_CAPACITY_FEATURE,
  continueCapacityPath,
  continueCapacitySupported,
  limitOffer,
} from '../../src/features/chat/limit-offer';

import { forkPeer } from '../../../shared/test/helpers/version';
/**
 * What the chat's limit banner offers (K19): "Continue on <account>" only for
 * an account the host says has capacity left for the session's model, the
 * first such one in the session menu's order, and a plain sentence when every
 * other signed-in account is known to have none. Older and remote hosts keep
 * the offer they had. The account ids and labels are synthetic.
 */

const account = (id: number, label: string, change: Partial<Account> = {}): Account => ({
  id,
  profile_id: 'abcdef0123',
  agent_type: 'claude-code',
  label,
  config_dir: `/preview/${label}`,
  skip_permissions_default: false,
  logged_in: true,
  created_at: '2026-12-08T10:00:00.000Z',
  ...change,
});

const a = account(1, 'a');
const b = account(2, 'b');
const c = account(3, 'c');
const out = account(4, 'out', { logged_in: false });
const accounts = [a, out, b, c];
const session = {
  kind: 'agent',
  agent_type: 'claude-code',
  account_id: a.id,
  status: 'waiting_input',
  worktree_missing: false,
} as Session;

const known = (model: string | null, remaining: Record<number, number | null>) =>
  ({
    state: 'known',
    capacity: {
      model,
      accounts: Object.entries(remaining).map(([id, value]) => ({
        account_id: Number(id),
        remaining_percentage: value,
      })),
    },
  }) as const;

describe('limitOffer', () => {
  it('offers the first account in menu order with capacity for the model', () => {
    expect(limitOffer(accounts, session, known('Haiku', { 2: 0, 3: 40, 4: null }))).toEqual({
      target: c,
      reserve: null,
      none: null,
    });
    expect(limitOffer(accounts, session, known('Haiku', { 2: 74, 3: 40 })).target).toBe(b);
  });

  it('says so plainly when every other signed-in account is known to have none', () => {
    expect(limitOffer(accounts, session, known('Fable', { 2: 0, 3: 0, 4: null }))).toEqual({
      target: null,
      reserve: null,
      none: 'No other account has capacity left for Fable.',
    });
    expect(limitOffer(accounts, session, known(null, { 2: 0, 3: 0 })).none).toBe(
      'No other account has capacity left.',
    );
  });

  it('offers nothing and says nothing while a capacity is unknown or the read failed', () => {
    expect(limitOffer(accounts, session, known('Fable', { 2: 0, 3: null }))).toEqual({
      target: null,
      reserve: null,
      none: null,
    });
    expect(limitOffer(accounts, session, known('Fable', { 2: 0 }))).toEqual({
      target: null,
      reserve: null,
      none: null,
    });
    expect(limitOffer(accounts, session, { state: 'failed' })).toEqual({
      target: null,
      reserve: null,
      none: null,
    });
  });

  it('keeps the place of the menu’s first account while it reads, so the banner does not jump', () => {
    expect(limitOffer(accounts, session, { state: 'pending' })).toEqual({
      target: null,
      reserve: b,
      none: null,
    });
  });

  it('keeps the earlier offer on a host that cannot say', () => {
    expect(limitOffer(accounts, session, { state: 'legacy' })).toEqual({
      target: b,
      reserve: null,
      none: null,
    });
  });

  it('offers nothing when the menu has no signed-in account to offer', () => {
    for (const read of [{ state: 'legacy' }, { state: 'pending' }, known(null, {})] as const)
      expect(limitOffer([a, out], session, read)).toEqual({
        target: null,
        reserve: null,
        none: null,
      });
  });
});

describe('continue capacity read', () => {
  it('asks only a local or SSH host on fork 81 or later', () => {
    expect(CONTINUE_CAPACITY_FEATURE).toEqual({ fork: 81 });
    expect(continueCapacitySupported(forkPeer(81), false)).toBe(true);
    expect(continueCapacitySupported(forkPeer(80), false)).toBe(false);
    expect(continueCapacitySupported(forkPeer(81), true)).toBe(false);
    expect(continueCapacitySupported(undefined, false)).toBe(false);
  });

  it('names the limit the chat shows in the query', () => {
    expect(continueCapacityPath('s 1')).toBe('/api/sessions/s%201/continue-capacity');
    expect(continueCapacityPath('s1', 'Sonnet 4')).toBe(
      '/api/sessions/s1/continue-capacity?limit_model=Sonnet+4',
    );
  });
});
