/**
 * The continue's seed source (memory and history M16c, brief section 3): the
 * one place outside `history/continue/` that reads an agent's continue seed,
 * so the operation itself receives plain data and imports nothing of an
 * agent. Refusals come in a fixed order, and a seed whose digest does not
 * match its content is a programming error.
 */
import { describe, expect, it } from 'vitest';
import type { Account } from '@puddle/shared';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { ApiError } from '../../src/http/errors.js';
import { continueSeedSource } from '../../src/history/continue-seed-source.js';
import { FAKE_CONTINUE_SEED, fakeContinueSeed } from '../helpers/fake-continue-seed.js';

const PROFILE = '0123456789';
const OTHER = 'abcdefabcd';

function world(options: {
  account?: Partial<Account> | null;
  adapter?: Partial<AgentAdapter> | null;
}) {
  const accounts = {
    get(id: number): Account {
      if (options.account === null) throw ApiError.notFound('account', id);
      return { id, profile_id: PROFILE, agent_type: 'fake', ...options.account } as Account;
    },
  };
  const adapters = {
    get(id: string): AgentAdapter {
      if (options.adapter === null)
        throw ApiError.badRequest('unknown_agent_type', `no adapter for agent type '${id}'`);
      return { id, ...options.adapter } as AgentAdapter;
    },
  };
  return continueSeedSource({ accounts, adapters });
}

function refusal(act: () => unknown): { status: number; code: string } {
  try {
    act();
  } catch (error) {
    if (error instanceof ApiError) return { status: error.status, code: error.code };
    throw error;
  }
  throw new Error('no refusal');
}

describe('continueSeedSource', () => {
  it('refuses an unknown account first', () => {
    const seedFor = world({ account: null, adapter: null });
    expect(refusal(() => seedFor(PROFILE, 7))).toEqual({ status: 404, code: 'not_found' });
  });

  it('refuses an account of another profile before reading its agent', () => {
    const seedFor = world({ account: { profile_id: OTHER }, adapter: null });
    const error = refusal(() => seedFor(PROFILE, 7));
    expect(error).toEqual({ status: 400, code: 'foreign_account' });
  });

  it('refuses an unknown agent type', () => {
    const seedFor = world({ adapter: null });
    expect(refusal(() => seedFor(PROFILE, 7))).toEqual({
      status: 400,
      code: 'unknown_agent_type',
    });
  });

  it('refuses an agent without a continue seed', () => {
    const seedFor = world({ adapter: {} });
    expect(refusal(() => seedFor(PROFILE, 7))).toEqual({
      status: 409,
      code: 'continue_unsupported',
    });
  });

  it('throws a programming error for a seed whose digest does not match', () => {
    const wrong = { ...fakeContinueSeed({ ...FAKE_CONTINUE_SEED }), instructions: '# Other\n' };
    const seedFor = world({ adapter: { continueSeed: () => wrong } });
    let caught: unknown;
    try {
      seedFor(PROFILE, 7);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(ApiError);
    expect((caught as Error).message).toBe('continue seed digest does not match');
  });

  it('answers an equal copy of the seed', () => {
    const seedFor = world({ adapter: { continueSeed: () => FAKE_CONTINUE_SEED } });
    const data = seedFor(PROFILE, 7);
    expect(data).toEqual({
      instructions: FAKE_CONTINUE_SEED.instructions,
      files: FAKE_CONTINUE_SEED.files,
      editPaths: FAKE_CONTINUE_SEED.editPaths,
      digest: FAKE_CONTINUE_SEED.digest,
    });
    expect(data).not.toBe(FAKE_CONTINUE_SEED);
    expect(data.files).not.toBe(FAKE_CONTINUE_SEED.files);
    expect(Object.keys(data).sort()).toEqual(['digest', 'editPaths', 'files', 'instructions']);
  });
});
