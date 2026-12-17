import { describe, expect, it } from 'vitest';
import {
  HISTORY_SEARCH_FEATURE,
  HISTORY_SEARCH_LIMITS,
  PROTOCOL_VERSION,
  historySearchQuerySchema,
  historySearchResponseSchema,
  normaliseHistorySearchQuery,
  supportsApplicationFeature,
  wsServerMessageSchema,
} from '../src/index.js';

const UUID = '0000abcd-0000-4000-8000-00000000000f';
const coverage = { known: 3, caught_up: 2, parked: 1, building: false, stopped: 'window_closed' };

describe('history search schemas (28.79)', () => {
  it('names the minor search arrived in', () => {
    expect(HISTORY_SEARCH_FEATURE).toEqual({ major: 28, minor: 79 });
    expect(supportsApplicationFeature(PROTOCOL_VERSION, HISTORY_SEARCH_FEATURE)).toBe(true);
    expect(supportsApplicationFeature({ major: 28, minor: 78 }, HISTORY_SEARCH_FEATURE)).toBe(
      false,
    );
  });

  it('normalises q and applies defaults', () => {
    expect(normaliseHistorySearchQuery(' a\u0000b\tc\u0085 ')).toBe('a b c');
    expect(historySearchQuerySchema.parse({ q: '  hello\u0000 ' })).toEqual({
      q: 'hello',
      scope: 'all',
      limit: 20,
    });
    expect(
      historySearchQuerySchema.parse({
        q: 'ab',
        scope: 'archive',
        project: '0123456789',
        limit: '3',
        client: 'tab_1-A',
      }),
    ).toEqual({ q: 'ab', scope: 'archive', project: '0123456789', limit: 3, client: 'tab_1-A' });
  });

  it('refuses a bad query', () => {
    for (const bad of [
      {},
      { q: 'a' },
      { q: ' a\u0000 ' },
      { q: 'x'.repeat(HISTORY_SEARCH_LIMITS.queryChars + 1) },
      { q: ' '.repeat(HISTORY_SEARCH_LIMITS.rawQueryChars + 1) },
      { q: 'ab', scope: 'other' },
      { q: 'ab', limit: '0' },
      { q: 'ab', limit: '21' },
      { q: 'ab', limit: '1e1' },
      { q: 'ab', project: 'ABCDEF0123' },
      { q: 'ab', client: 'a b' },
      { q: 'ab', client: 'x'.repeat(33) },
      { q: 'ab', extra: '1' },
    ])
      expect(historySearchQuerySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });

  it('bounds the reply', () => {
    const hit = (target: object) => ({
      role: 'user',
      at: null,
      snippet: 'a hello b',
      marks: [[2, 5]],
      target,
    });
    const reply = {
      conversations: [
        {
          kind: 'chat',
          title: null,
          title_cut: false,
          updated: null,
          hits: [
            hit({ kind: 'session', project: '0123456789', session: UUID, cursor: 'abc' }),
            hit({ kind: 'conversation', agent: 'claude-code', ref: 'r', cursor: 'abc' }),
            hit({ kind: 'archive', uuid: UUID, message: null }),
          ],
        },
      ],
      coverage,
      cut: false,
      partial: false,
      project_cut: false,
    };
    expect(historySearchResponseSchema.parse(reply)).toEqual(reply);
    const broken = [
      { ...reply, conversations: [{ ...reply.conversations[0], hits: [] }] },
      {
        ...reply,
        conversations: [
          { ...reply.conversations[0], hits: Array(4).fill(reply.conversations[0]!.hits[0]) },
        ],
      },
      { ...reply, conversations: Array(21).fill(reply.conversations[0]) },
      {
        ...reply,
        conversations: [
          {
            ...reply.conversations[0],
            hits: [{ ...reply.conversations[0]!.hits[0], marks: [[5, 5]] }],
          },
        ],
      },
      {
        ...reply,
        conversations: [
          {
            ...reply.conversations[0],
            hits: [{ ...reply.conversations[0]!.hits[0], snippet: 'x'.repeat(301), marks: [] }],
          },
        ],
      },
      {
        ...reply,
        conversations: [
          {
            ...reply.conversations[0],
            hits: [hit({ kind: 'archive', uuid: UUID, message: 0 })],
          },
        ],
      },
      { ...reply, coverage: { ...coverage, stopped: 'other' } },
      { ...reply, extra: 1 },
    ];
    for (const bad of broken)
      expect(historySearchResponseSchema.safeParse(bad).success).toBe(false);
  });

  it('carries the coverage event', () => {
    const event = { t: 'history-index', profile_id: '0123456789', coverage };
    expect(wsServerMessageSchema.parse(event)).toEqual(event);
    expect(
      wsServerMessageSchema.safeParse({ ...event, coverage: { ...coverage, known: -1 } }).success,
    ).toBe(false);
  });
});
