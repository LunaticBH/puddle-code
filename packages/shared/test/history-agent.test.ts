import { describe, expect, it } from 'vitest';
import {
  AGENT_HISTORY_ERROR_CODES,
  AGENT_HISTORY_ERRORS,
  AGENT_HISTORY_LIMITS,
  AGENT_HISTORY_REPLY_HEADER,
  AGENT_HISTORY_VERSION,
  HISTORY_AGENT_FEATURE,
  HISTORY_LINK_LIMITS,
  HISTORY_SEARCH_LIMITS,
  PROTOCOL_VERSION,
  agentHistoryContextQuerySchema,
  agentHistoryContextResponseSchema,
  agentHistoryErrorSchema,
  agentHistorySearchQuerySchema,
  agentHistorySearchResponseSchema,
  supportsApplicationFeature,
} from '../src/index.js';

/**
 * The agent history routes' shapes (application 28.83, memory and history
 * M12b). Every object is strict. The skill script (M13) checks the same bounds
 * by hand, so `v: 1` fixes each of them.
 */
const LINK = 'puddle://chat/0123456789/claude-code/abc?m=10000000-0000-4000-8000-000000000001';

const hit = { role: 'user', at: '2026-01-01T00:00:00Z', excerpt: 'an excerpt', link: LINK };
const conversation = {
  source: 'chat',
  title: 'A chat',
  title_cut: false,
  updated: null,
  hits: [hit],
};
const search = {
  v: 1,
  conversations: [conversation],
  coverage: { known: 3, searched: 2, building: false },
  incomplete: false,
  trimmed: false,
};
const message = { role: 'assistant', at: null, text: 'hello', cut: false, hit: true };
const context = {
  v: 1,
  source: 'archive',
  title: null,
  title_cut: false,
  messages: [message],
  more_before: false,
  more_after: true,
  left_out: 0,
  trimmed: false,
};

describe('agent history shapes (M12b)', () => {
  it('is application 28.83, supported by the current version', () => {
    expect(HISTORY_AGENT_FEATURE).toEqual({ major: 28, minor: 83 });
    expect(supportsApplicationFeature(PROTOCOL_VERSION, HISTORY_AGENT_FEATURE)).toBe(true);
    expect(AGENT_HISTORY_VERSION).toBe(1);
    expect(AGENT_HISTORY_REPLY_HEADER).toBe('Puddle-History-Reply');
  });

  it('keeps its bounds equal to the owner search and the link grammar where they are the same', () => {
    expect(AGENT_HISTORY_LIMITS.excerptChars).toBe(HISTORY_SEARCH_LIMITS.snippetChars);
    expect(AGENT_HISTORY_LIMITS.linkChars).toBe(HISTORY_LINK_LIMITS.chars);
    expect(AGENT_HISTORY_LIMITS.beforeMax + AGENT_HISTORY_LIMITS.afterMax).toBe(20);
  });

  it('parses a search query, with limit 10 by default, and refuses everything else', () => {
    expect(agentHistorySearchQuerySchema.parse({ q: '  two words ' })).toEqual({
      q: 'two words',
      limit: 10,
    });
    expect(agentHistorySearchQuerySchema.parse({ q: 'ab', limit: '3' })).toEqual({
      q: 'ab',
      limit: 3,
    });
    for (const query of [
      {},
      { q: 'a' },
      { q: 'ab', limit: '11' },
      { q: 'ab', limit: '0' },
      { q: 'ab', limit: '1e1' },
      { q: 'ab', limit: '+3' },
      { q: 'ab', scope: 'all' },
      { q: 'ab', project: '0123456789' },
      { q: 'ab', client: 'x' },
    ])
      expect(agentHistorySearchQuerySchema.safeParse(query).success, JSON.stringify(query)).toBe(
        false,
      );
  });

  it('accepts a full search reply and refuses an unknown field, v 2, 11 conversations and 4 hits', () => {
    expect(agentHistorySearchResponseSchema.parse(search)).toEqual(search);
    const archive = { ...conversation, source: 'archive', hits: [{ ...hit, link: null }] };
    expect(
      agentHistorySearchResponseSchema.safeParse({ ...search, conversations: [archive] }).success,
    ).toBe(true);
    for (const reply of [
      { ...search, extra: 1 },
      { ...search, v: 2 },
      { ...search, conversations: Array(11).fill(conversation) },
      { ...search, conversations: [{ ...conversation, hits: Array(4).fill(hit) }] },
      { ...search, conversations: [{ ...conversation, hits: [] }] },
      { ...search, conversations: [{ ...conversation, session: 'x' }] },
      { ...search, conversations: [{ ...conversation, hits: [{ ...hit, marks: [] }] }] },
      { ...search, conversations: [{ ...conversation, title: 'x'.repeat(201) }] },
      {
        ...search,
        conversations: [{ ...conversation, hits: [{ ...hit, excerpt: 'x'.repeat(301) }] }],
      },
      {
        ...search,
        conversations: [{ ...conversation, hits: [{ ...hit, link: 'https://e.test/' }] }],
      },
      { ...search, conversations: [{ ...conversation, hits: [{ ...hit, link: `${LINK}%20` }] }] },
      { ...search, coverage: { known: 1, searched: 1, building: false, parked: 0 } },
    ])
      expect(agentHistorySearchResponseSchema.safeParse(reply).success).toBe(false);
  });

  it('parses a context query, with 4 and 5 by default, and refuses a bad link, 20 messages and a 2,049-character link', () => {
    const parsed = agentHistoryContextQuerySchema.parse({ link: LINK });
    expect(parsed).toMatchObject({ before: 4, after: 5, link: { kind: 'chat', ref: 'abc' } });
    expect(
      agentHistoryContextQuerySchema.parse({ link: LINK, before: '0', after: '10' }),
    ).toMatchObject({ before: 0, after: 10 });
    for (const query of [
      {},
      { link: 'puddle://nothing' },
      { link: `${LINK}${'x'.repeat(2_049 - LINK.length)}` },
      { link: LINK, before: '10', after: '10' },
      { link: LINK, before: '11' },
      { link: LINK, after: '-1' },
      { link: LINK, extra: '1' },
    ])
      expect(agentHistoryContextQuerySchema.safeParse(query).success, JSON.stringify(query)).toBe(
        false,
      );
  });

  it('accepts a full context reply and refuses an unknown field, v 2, 21 messages and two hits', () => {
    expect(agentHistoryContextResponseSchema.parse(context)).toEqual(context);
    for (const reply of [
      { ...context, extra: 1 },
      { ...context, v: 2 },
      { ...context, messages: Array(21).fill({ ...message, hit: false }) },
      { ...context, messages: [message, message] },
      { ...context, messages: [{ ...message, role: 'tool' }] },
      { ...context, left_out: -1 },
    ])
      expect(agentHistoryContextResponseSchema.safeParse(reply).success).toBe(false);
  });

  it('gives every error code its status and copy, in a strict error body', () => {
    expect(Object.keys(AGENT_HISTORY_ERRORS)).toEqual([...AGENT_HISTORY_ERROR_CODES]);
    expect(Object.isFrozen(AGENT_HISTORY_ERRORS)).toBe(true);
    const statuses = Object.fromEntries(
      Object.entries(AGENT_HISTORY_ERRORS).map(([code, value]) => [code, value.status]),
    );
    expect(statuses).toEqual({
      history_grant_refused: 401,
      forbidden_host: 403,
      forbidden_origin: 403,
      not_found: 404,
      invalid_query: 400,
      history_query_empty: 400,
      history_link_gone: 404,
      history_agent_limited: 429,
      history_busy: 503,
      history_slow: 503,
      history_unavailable: 503,
      host_maintenance: 503,
      internal: 500,
    });
    for (const [code, value] of Object.entries(AGENT_HISTORY_ERRORS)) {
      expect(Object.isFrozen(value)).toBe(true);
      const body = { v: 1, error: { code, message: value.message } };
      expect(agentHistoryErrorSchema.parse(body)).toEqual(body);
      expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(400);
    }
    expect(
      agentHistoryErrorSchema.safeParse({ v: 1, error: { code: 'other', message: 'x' } }).success,
    ).toBe(false);
    expect(
      agentHistoryErrorSchema.safeParse({
        v: 1,
        error: { code: 'internal', message: 'x'.repeat(201) },
      }).success,
    ).toBe(false);
  });
});
