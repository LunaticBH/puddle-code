import { describe, expect, it } from 'vitest';
import {
  HISTORY_ARCHIVE_FEATURE,
  HISTORY_ARCHIVE_LIMITS,
  HISTORY_ARCHIVE_PART_HEADER,
  PROTOCOL_VERSION,
  historyArchiveArtifactNumberSchema,
  historyArchiveBlockQuerySchema,
  historyArchiveListQuerySchema,
  historyArchiveListResponseSchema,
  historyArchivePageQuerySchema,
  historyArchivePageSchema,
  historyArchiveUuidSchema,
  supportsApplicationFeature,
} from '../src/index.js';

const UUID = '0000abcd-0000-4000-8000-00000000000f';

describe('history archive schemas (28.78)', () => {
  it('names the minor the archive routes arrived in', () => {
    expect(HISTORY_ARCHIVE_FEATURE).toEqual({ major: 28, minor: 78 });
    expect(supportsApplicationFeature(PROTOCOL_VERSION, HISTORY_ARCHIVE_FEATURE)).toBe(true);
    expect(supportsApplicationFeature({ major: 28, minor: 77 }, HISTORY_ARCHIVE_FEATURE)).toBe(
      false,
    );
  });

  it('takes only lower-case uuids', () => {
    expect(historyArchiveUuidSchema.safeParse(UUID).success).toBe(true);
    for (const bad of [UUID.toUpperCase(), 'x', `${UUID}.md`, '../x', ''])
      expect(historyArchiveUuidSchema.safeParse(bad).success, bad).toBe(false);
  });

  it('parses decimal queries and refuses everything else', () => {
    expect(historyArchiveListQuerySchema.parse({ limit: '200', q: 'a*"b' })).toEqual({
      limit: 200,
      q: 'a*"b',
    });
    for (const bad of [
      { limit: '0' },
      { limit: '201' },
      { limit: '1e2' },
      { limit: ' 5' },
      { q: '' },
      { q: 'x'.repeat(201) },
      { cursor: 'a b' },
      { other: '1' },
    ])
      expect(historyArchiveListQuerySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    expect(historyArchivePageQuerySchema.parse({ from: '4200', limit: '100' })).toEqual({
      from: 4200,
      limit: 100,
    });
    expect(historyArchivePageQuerySchema.parse({ before: '4200' })).toEqual({ before: 4200 });
    expect(historyArchivePageQuerySchema.parse({ from: '7', part: '1000' })).toEqual({
      from: 7,
      part: 1000,
    });
    for (const bad of [
      { from: '0' },
      { from: '-1' },
      { limit: '101' },
      { before: '0' },
      { from: '3', before: '9' },
      { part: '2' },
      { before: '9', part: '2' },
      { from: '3', part: '-1' },
    ])
      expect(historyArchivePageQuerySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    expect(historyArchiveBlockQuerySchema.parse({ offset: '0', length: '262144' })).toEqual({
      offset: 0,
      length: HISTORY_ARCHIVE_LIMITS.rangeBytes,
    });
    for (const bad of [
      { offset: '0', length: '0' },
      { offset: '0', length: '262145' },
      { offset: '-1', length: '1' },
      { length: '1' },
    ])
      expect(historyArchiveBlockQuerySchema.safeParse(bad).success).toBe(false);
    expect(HISTORY_ARCHIVE_PART_HEADER).toBe('x-puddle-part');
    expect(historyArchiveArtifactNumberSchema.parse('3')).toBe(3);
    for (const bad of ['0', '-1', 'x', '1.5', '01'])
      expect(historyArchiveArtifactNumberSchema.safeParse(bad).success, bad).toBe(false);
  });

  it('keeps replies strict', () => {
    const list = {
      chats: [
        {
          uuid: UUID,
          title: 'A chat',
          title_cut: false,
          created: null,
          updated: null,
          messages: 2,
          artifacts: 0,
          account: { id: null, label: 'Account' },
          continued: [],
          continued_cut: false,
          superseded: 1,
        },
      ],
      total: 1,
      matched: 1,
      next: null,
      rebuilt: {
        reason: 'missing',
        lost: ['account_ids', 'continued_projects'],
        unreadable: 0,
        omitted: 0,
      },
    };
    expect(historyArchiveListResponseSchema.parse(list)).toEqual(list);
    expect(historyArchiveListResponseSchema.safeParse({ ...list, extra: 1 }).success).toBe(false);
    // A readable manifest brought in line with the chat files on disk (X1).
    const reconciled = {
      ...list,
      rebuilt: { reason: 'reconciled', lost: ['account_ids'], unreadable: 1, omitted: 0 },
    };
    expect(historyArchiveListResponseSchema.parse(reconciled)).toEqual(reconciled);
    expect(
      historyArchiveListResponseSchema.safeParse({
        ...list,
        rebuilt: { ...list.rebuilt, reason: 'other' },
      }).success,
    ).toBe(false);
    const page = {
      chat: {
        uuid: UUID,
        title: 'A chat',
        title_cut: false,
        created: '2026-03-03T10:00:00Z',
        updated: null,
        messages: 1,
        artifacts: 1,
        account: null,
        archive_format: 1,
        entries: [
          {
            number: 1,
            kind: 'app artifact',
            type: 'unknown',
            title: 'Plan',
            url: null,
            message: 1,
            recovered: true,
          },
        ],
        entries_cut: false,
      },
      total: 1,
      first: 1,
      last: 1,
      messages: [
        {
          number: 1,
          sender: 'human',
          time: null,
          uuid: null,
          first_part: 0,
          parts: [
            {
              type: 'tool-result',
              name: 'search',
              text: 'x',
              offset: 10,
              length: 70_000,
              shown: 1,
            },
          ],
          rest: { offset: 70_100, length: 900, part: 1 },
        },
      ],
    };
    expect(historyArchivePageSchema.parse(page)).toEqual(page);
    const noPart = structuredClone(page);
    delete (noPart.messages[0]!.rest as { part?: number }).part;
    expect(historyArchivePageSchema.safeParse(noPart).success).toBe(false);
    const badPart = structuredClone(page);
    (badPart.messages[0]!.parts[0] as { type: string }).type = 'script';
    expect(historyArchivePageSchema.safeParse(badPart).success).toBe(false);
  });
});
