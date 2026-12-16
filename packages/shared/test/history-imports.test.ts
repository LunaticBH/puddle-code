import { describe, expect, it } from 'vitest';
import {
  HISTORY_IMPORT_FEATURE,
  PROTOCOL_VERSION,
  deleteProfileQuerySchema,
  deleteProfileResponseSchema,
  historyImportReportSchema,
  historyImportResponseSchema,
  historyImportSchema,
  historyImportsResponseSchema,
  profileHistoryCountsSchema,
  supportsApplicationFeature,
  wsServerMessageSchema,
  hostPurgeHistorySchema,
} from '../src/index.js';

/** Memory and history M5 (application 28.77): import routes, events and the deletion guard. */
const running = {
  id: '0123456789abcdef',
  profile_id: 'a1b2c3d4e5',
  account_id: 3,
  state: 'running',
  phase: 'writing',
  done: 2,
  total: null,
  bytes: 4096,
  error: null,
} as const;

const report = {
  id: '0123456789abcdef',
  state: 'completed',
  error: null,
  started: '2026-12-16T12:00:00.000Z',
  finished: '2026-12-16T12:00:01.000Z',
  counts: { new: 2, unchanged: 0, rerendered: 0, replaced: 0, superseded: 0, skipped: 1 },
  skipped: [
    { part: 1, index: 4, uuid: '0b6f0000-0000-4000-8000-000000000001', reason: 'too_large' },
  ],
  skipped_omitted: 0,
  unread: [{ part: 1, index: 7, uuid: null, reason: 'missing_uuid' }],
  unread_omitted: 0,
  artifacts: { written: 1, too_large: 0, path_too_long: 0, not_written: 0, held: 0 },
  chats: 2,
  bytes_written: 8192,
  members: {
    conversations_read: 3,
    ended_early: [{ part: 1, member: 'conversations.json', items: 3 }],
    wrong_shape: [{ part: 2, member: 'projects/*.json' }],
    unopened: 1,
    omitted: 0,
  },
} as const;

describe('history imports (28.77)', () => {
  it('declares the import routes, events and deletion guard in 28.77', () => {
    // The current protocol keeps the feature; `api.test.ts` pins the exact version.
    expect(supportsApplicationFeature(PROTOCOL_VERSION, HISTORY_IMPORT_FEATURE)).toBe(true);
    expect(HISTORY_IMPORT_FEATURE).toEqual({ major: 28, minor: 77 });
    expect(supportsApplicationFeature({ major: 28, minor: 76 }, HISTORY_IMPORT_FEATURE)).toBe(
      false,
    );
    expect(supportsApplicationFeature({ major: 28, minor: 77 }, HISTORY_IMPORT_FEATURE)).toBe(true);
  });

  it('reads an import and its report, and refuses anything that could carry text', () => {
    expect(historyImportSchema.parse(running)).toEqual(running);
    expect(historyImportReportSchema.parse(report)).toEqual(report);
    expect(historyImportResponseSchema.parse({ import: running, report: null }).report).toBeNull();
    expect(historyImportsResponseSchema.parse({ running, last: null }).running).toEqual(running);
    // Strict shapes: no title, name or path can ride along.
    expect(historyImportSchema.safeParse({ ...running, title: 'x' }).success).toBe(false);
    expect(historyImportReportSchema.safeParse({ ...report, name: 'x' }).success).toBe(false);
    expect(
      historyImportReportSchema.safeParse({
        ...report,
        skipped: [{ ...report.skipped[0], uuid: 'not a uuid but a title' }],
      }).success,
    ).toBe(false);
    // The held count is part of the report (X1).
    const { held: _held, ...withoutHeld } = report.artifacts;
    expect(historyImportReportSchema.safeParse({ ...report, artifacts: withoutHeld }).success).toBe(
      false,
    );
    expect(historyImportSchema.safeParse({ ...running, id: '../x' }).success).toBe(false);
    expect(historyImportReportSchema.safeParse({ ...report, state: 'running' }).success).toBe(
      false,
    );
    expect(
      historyImportReportSchema.safeParse({
        ...report,
        skipped: Array.from({ length: 1_001 }, () => report.skipped[0]),
      }).success,
    ).toBe(false);
  });

  it('names only the fixed export members in what the reader met (X2)', () => {
    const members = (value: object) =>
      historyImportReportSchema.safeParse({ ...report, members: { ...report.members, ...value } })
        .success;
    // A member name from the export cannot ride along: only the fixed names pass.
    expect(members({ wrong_shape: [{ part: 1, member: 'projects/secret.json' }] })).toBe(false);
    expect(
      members({ ended_early: [{ part: 1, member: 'memories.json', items: 0, name: 'x' }] }),
    ).toBe(false);
    expect(
      members({ wrong_shape: Array.from({ length: 1_001 }, () => report.members.wrong_shape[0]) }),
    ).toBe(false);
    expect(members({ unopened: -1 })).toBe(false);
    const { members: _members, ...withoutMembers } = report;
    expect(historyImportReportSchema.safeParse(withoutMembers).success).toBe(false);
  });

  it('carries the progress and change events with no session', () => {
    const progress = { t: 'history-import', profile_id: 'a1b2c3d4e5', import: running };
    expect(wsServerMessageSchema.parse(progress)).toEqual(progress);
    const changed = { t: 'history-changed', profile_id: 'a1b2c3d4e5' };
    expect(wsServerMessageSchema.parse(changed)).toEqual(changed);
  });

  it('reads the deletion query and the 409 details', () => {
    expect(deleteProfileQuerySchema.parse({})).toEqual({});
    expect(deleteProfileQuerySchema.parse({ history: 'delete' })).toEqual({ history: 'delete' });
    expect(deleteProfileQuerySchema.safeParse({ history: 'keep' }).success).toBe(false);
    expect(profileHistoryCountsSchema.parse({ conversations: 3, archived_chats: 2 })).toEqual({
      conversations: 3,
      archived_chats: 2,
    });
    expect(
      profileHistoryCountsSchema.safeParse({ conversations: -1, archived_chats: 0 }).success,
    ).toBe(false);
    // A count that stopped at its bound is a floor, and says so.
    const floor = { conversations: 997, archived_chats: 0, partial: true };
    expect(profileHistoryCountsSchema.parse(floor)).toEqual(floor);
    expect(profileHistoryCountsSchema.safeParse({ ...floor, partial: false }).success).toBe(false);
    // An import staged, uploading or running for the profile is history too (X3).
    const importing = { conversations: 0, archived_chats: 0, importing: true };
    expect(profileHistoryCountsSchema.parse(importing)).toEqual(importing);
    expect(profileHistoryCountsSchema.safeParse({ ...importing, importing: false }).success).toBe(
      false,
    );
  });

  it('reads a deletion that left files behind', () => {
    // 204 when every file went. 200 with this strict body when some remain (X3).
    expect(deleteProfileResponseSchema.parse({ files_left: true })).toEqual({ files_left: true });
    expect(deleteProfileResponseSchema.safeParse({ files_left: false }).success).toBe(false);
    expect(deleteProfileResponseSchema.safeParse({ files_left: true, path: '/x' }).success).toBe(
      false,
    );
  });
});

describe('the purge review counts (28.77)', () => {
  it('holds counts only, strictly', () => {
    const counts = { profiles: 2, conversations: 7, archived_chats: 1, partial: false };
    expect(hostPurgeHistorySchema.parse(counts)).toEqual(counts);
    expect(hostPurgeHistorySchema.safeParse({ ...counts, path: '/home' }).success).toBe(false);
    expect(hostPurgeHistorySchema.safeParse({ ...counts, conversations: -1 }).success).toBe(false);
  });
});
