import { describe, expect, it } from 'vitest';
import {
  CONTINUE_CAPACITY_LIMITS,
  continueCapacityQuerySchema,
  continueCapacitySchema,
  limitModelSchema,
} from '../src/index.js';

/**
 * `GET /api/sessions/:id/continue-capacity` (fork protocol 81, K19): how much
 * each other account has left for the session's model, for the chat's limit
 * banner. Fixtures are synthetic.
 */
describe('continue capacity schemas', () => {
  it('parses a reply for one model and one for every window', () => {
    const reply = {
      model: 'Haiku',
      accounts: [
        { account_id: 2, remaining_percentage: 74 },
        { account_id: 3, remaining_percentage: null },
      ],
    };
    expect(continueCapacitySchema.parse(reply)).toEqual(reply);
    const every = { model: null, accounts: [] };
    expect(continueCapacitySchema.parse(every)).toEqual(every);
  });

  it('refuses a percentage out of range, too many accounts and a stray key', () => {
    const parse = (value: unknown) => continueCapacitySchema.safeParse(value).success;
    expect(parse({ model: null, accounts: [{ account_id: 2, remaining_percentage: 101 }] })).toBe(
      false,
    );
    expect(parse({ model: null, accounts: [{ account_id: 2, remaining_percentage: -1 }] })).toBe(
      false,
    );
    const many = Array.from({ length: CONTINUE_CAPACITY_LIMITS.accounts + 1 }, (_, index) => ({
      account_id: index + 1,
      remaining_percentage: 1,
    }));
    expect(parse({ model: null, accounts: many })).toBe(false);
    expect(parse({ model: null, accounts: [], windows: [] })).toBe(false);
  });

  it('takes the limit the chat shows as its only query key', () => {
    expect(continueCapacityQuerySchema.parse({ limit_model: 'Fable' })).toEqual({
      limit_model: 'Fable',
    });
    expect(continueCapacityQuerySchema.parse({})).toEqual({});
    expect(continueCapacityQuerySchema.safeParse({ model: 'Fable' }).success).toBe(false);
    expect(continueCapacityQuerySchema.safeParse({ limit_model: '../x' }).success).toBe(false);
  });

  it('names a model in plain words only', () => {
    for (const name of ['Fable', 'Opus', 'Sonnet 4', 'claude-haiku-5-5'])
      expect(limitModelSchema.safeParse(name).success).toBe(true);
    for (const name of ['', ' Fable', 'a'.repeat(33), 'Fable\nlimit', '<b>'])
      expect(limitModelSchema.safeParse(name).success).toBe(false);
  });
});
