import { describe, expect, it } from 'vitest';
import {
  HISTORY_LINK_LIMITS,
  HISTORY_LINKS_FEATURE,
  PROTOCOL_VERSION,
  historyConversationPageQuerySchema,
  historyResolveQuerySchema,
  historyResolveResponseSchema,
  supportsApplicationFeature,
  transcriptPageQuerySchema,
} from '../src/index.js';

const PROFILE = '0123456789';
const RECORD = '0000abcd-0000-4000-8000-00000000000f';
const CHAT = `puddle://chat/${PROFILE}/claude-code/a-ref?m=${RECORD}`;
const ARCHIVE = `puddle://archive/${PROFILE}/${RECORD}?m=3`;

describe('history link resolve schemas (28.80)', () => {
  it('names the minor links arrived in', () => {
    expect(PROTOCOL_VERSION).toEqual({ major: 28, minor: 81 });
    expect(HISTORY_LINKS_FEATURE).toEqual({ major: 28, minor: 80 });
    expect(supportsApplicationFeature(PROTOCOL_VERSION, HISTORY_LINKS_FEATURE)).toBe(true);
    expect(supportsApplicationFeature({ major: 28, minor: 79 }, HISTORY_LINKS_FEATURE)).toBe(false);
  });

  it('accepts one link the grammar names, parsed, and nothing else', () => {
    expect(historyResolveQuerySchema.parse({ link: CHAT })).toEqual({
      link: {
        kind: 'chat',
        profile: PROFILE,
        agent: 'claude-code',
        ref: 'a-ref',
        message: RECORD,
      },
    });
    expect(historyResolveQuerySchema.parse({ link: ARCHIVE }).link).toEqual({
      kind: 'archive',
      profile: PROFILE,
      uuid: RECORD,
      message: 3,
    });
    for (const value of [
      {},
      { link: '' },
      { link: `${CHAT}&x=1` },
      { link: CHAT.replace('?m=', '?n=') },
      { link: `puddle://chat/${PROFILE}/claude-code/a%2Fref?m=${RECORD}` },
      { link: `puddle://${RECORD}/src/file.ts` },
      { link: `puddle://archive/${PROFILE}/${RECORD}?m=0` },
      { link: CHAT + 'x'.repeat(HISTORY_LINK_LIMITS.chars) },
      { link: CHAT, other: '1' },
      { link: [CHAT, CHAT] },
    ])
      expect(historyResolveQuerySchema.safeParse(value).success, JSON.stringify(value)).toBe(false);
  });

  it('answers a target or moved, strictly', () => {
    const session = {
      result: 'target',
      target: {
        kind: 'session',
        project: '0123456789',
        session: '00000000-0000-4000-8000-000000000001',
        cursor: 'eyJ2IjoxfQ',
      },
    };
    expect(historyResolveResponseSchema.parse(session)).toEqual(session);
    const archive = { result: 'target', target: { kind: 'archive', uuid: RECORD, message: null } };
    expect(historyResolveResponseSchema.parse(archive)).toEqual(archive);
    expect(historyResolveResponseSchema.parse({ result: 'moved' })).toEqual({ result: 'moved' });
    for (const value of [
      { result: 'moved', target: archive.target },
      { result: 'target' },
      { result: 'gone' },
      { ...archive, extra: 1 },
    ])
      expect(historyResolveResponseSchema.safeParse(value).success, JSON.stringify(value)).toBe(
        false,
      );
  });
});

describe('the conversation page query (28.80)', () => {
  const values: unknown[] = [
    {},
    { before: 'eyJ2IjoxfQ', limit: '200' },
    { after: 'eyJ2IjoxfQ', limit: '1' },
    { limit: '0' },
    { limit: '201' },
    { limit: '05' },
    { before: 'a', after: 'b' },
    { before: 'a+b' },
    { order: 'asc' },
  ];

  it('parses as the session query does, without the subagent field', () => {
    for (const value of values) {
      const session = transcriptPageQuerySchema.safeParse(value);
      const conversation = historyConversationPageQuerySchema.safeParse(value);
      expect(conversation.success, JSON.stringify(value)).toBe(session.success);
      expect(conversation.data, JSON.stringify(value)).toEqual(session.data);
    }
    for (const value of [{ agent: 'ab12' }, { agent: 'ab12', before: 'eyJ2IjoxfQ' }]) {
      expect(transcriptPageQuerySchema.safeParse(value).success).toBe(true);
      expect(historyConversationPageQuerySchema.safeParse(value).success).toBe(false);
    }
  });

  it('leaves the session query as it was', () => {
    // Still one strict object with its refinement: both cursors are refused.
    expect(
      transcriptPageQuerySchema.safeParse({ before: 'eyJ2IjoxfQ', after: 'eyJ2IjoxfQ' }).success,
    ).toBe(false);
    expect(transcriptPageQuerySchema.parse({ agent: 'ab12', limit: '5' })).toEqual({
      agent: 'ab12',
      limit: 5,
    });
  });
});
