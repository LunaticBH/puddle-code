import { describe, expect, it } from 'vitest';
import {
  agentTypeSchema,
  HISTORY_CONTINUE_PREFLIGHT_FEATURE,
  HISTORY_CONTINUE_UNKNOWN,
  historyArchiveHeaderSchema,
  historyContinuePreflightQuerySchema,
  historyContinuePreflightSchema,
  PROTOCOL_VERSION,
  supportsApplicationFeature,
  type HistoryContinuePreflight,
} from '../src/index.js';

const UUID = '0000abcd-0000-4000-8000-00000000000f';

function full(): HistoryContinuePreflight {
  return {
    uuid: UUID,
    account_id: 7,
    import_account_id: { state: 'known', id: 3 },
    artifacts: {
      state: 'known',
      counts: {
        to_pull: { app_artifact: 1, claude_code_artifact: 2, other: 0 },
        recovered: 4,
        held: 0,
        too_large: 1,
        missing: 0,
      },
    },
    cost: { state: 'known', parts: 12, tokens: 340_000, complete: true },
    folder_trust: { state: 'trusted' },
    edit_paths: ['HANDOFF.md', 'docs/'],
    launch: { state: 'ok' },
    room: { state: 'ok', required_bytes: 100, room_bytes: 1_000 },
    continued: {
      state: 'known',
      projects: [{ project_id: 'a1b2c3d4e5', created: '2026-12-19T10:00:00.000Z' }],
      cut: false,
    },
    running: false,
    import_running: false,
  };
}

function unknowns(reason: (typeof HISTORY_CONTINUE_UNKNOWN)[number] = 'unavailable') {
  const u = { state: 'unknown' as const, reason };
  return {
    ...full(),
    import_account_id: u,
    artifacts: u,
    cost: u,
    folder_trust: u,
    room: u,
    continued: u,
    launch: { state: 'refused' as const, code: 'account_logged_out', status: 409 },
  };
}

const parses = (value: unknown) => historyContinuePreflightSchema.safeParse(value).success;
const UNIONS = [
  'import_account_id',
  'artifacts',
  'cost',
  'folder_trust',
  'room',
  'continued',
] as const;

describe('the continue preflight schemas (28.85)', () => {
  it('names the minor the preflight arrived in', () => {
    expect(HISTORY_CONTINUE_PREFLIGHT_FEATURE).toEqual({ major: 28, minor: 85 });
    expect(supportsApplicationFeature(PROTOCOL_VERSION, HISTORY_CONTINUE_PREFLIGHT_FEATURE)).toBe(
      true,
    );
    expect(
      supportsApplicationFeature({ major: 28, minor: 84 }, HISTORY_CONTINUE_PREFLIGHT_FEATURE),
    ).toBe(false);
  });

  it('accepts a reply with every field read, and one with every field unknown', () => {
    expect(historyContinuePreflightSchema.parse(full())).toEqual(full());
    expect(parses(unknowns())).toBe(true);
    for (const reason of HISTORY_CONTINUE_UNKNOWN) expect(parses(unknowns(reason))).toBe(true);
  });

  it('refuses an unknown with no reason, an unlisted reason or an extra key', () => {
    for (const field of UNIONS) {
      expect(parses({ ...full(), [field]: { state: 'unknown' } }), field).toBe(false);
      expect(parses({ ...full(), [field]: { state: 'unknown', reason: 'guess' } }), field).toBe(
        false,
      );
      expect(
        parses({ ...full(), [field]: { state: 'unknown', reason: 'unavailable', note: 'x' } }),
        field,
      ).toBe(false);
    }
  });

  it('holds all five artifact states and no sixth', () => {
    const { missing: _missing, ...four } = (full().artifacts as { counts: Record<string, unknown> })
      .counts;
    expect(parses({ ...full(), artifacts: { state: 'known', counts: four } })).toBe(false);
    const six = { ...(full().artifacts as { counts: object }).counts, lost: 1 };
    expect(parses({ ...full(), artifacts: { state: 'known', counts: six } })).toBe(false);
  });

  it('bounds the edit paths', () => {
    const path = 'p'.repeat(256);
    expect(parses({ ...full(), edit_paths: Array.from({ length: 16 }, () => path) })).toBe(true);
    expect(parses({ ...full(), edit_paths: Array.from({ length: 17 }, () => 'a') })).toBe(false);
    expect(parses({ ...full(), edit_paths: [''] })).toBe(false);
    expect(parses({ ...full(), edit_paths: ['p'.repeat(257)] })).toBe(false);
  });

  it('carries a launch refusal as its code and status only', () => {
    const refused = { state: 'refused', code: 'account_logged_out', status: 409 };
    expect(parses({ ...full(), launch: refused })).toBe(true);
    expect(parses({ ...full(), launch: { ...refused, login: 'unanswered' } })).toBe(true);
    expect(parses({ ...full(), launch: { ...refused, login: 'logged_out' } })).toBe(true);
    for (const bad of [
      { ...refused, message: 'x' },
      { ...refused, code: 'Account' },
      { ...refused, code: 'account logged' },
      { ...refused, code: `a${'b'.repeat(64)}` },
      { ...refused, status: 200 },
      { ...refused, status: 600 },
      { ...refused, login: 'expired' },
    ]) {
      expect(parses({ ...full(), launch: bad }), JSON.stringify(bad)).toBe(false);
    }
  });

  it('bounds the continued projects', () => {
    const project = { project_id: 'a1b2c3d4e5', created: 'x' };
    const projects = (n: number) => Array.from({ length: n }, () => project);
    expect(
      parses({ ...full(), continued: { state: 'known', projects: projects(50), cut: true } }),
    ).toBe(true);
    expect(
      parses({ ...full(), continued: { state: 'known', projects: projects(51), cut: true } }),
    ).toBe(false);
    expect(
      parses({
        ...full(),
        continued: {
          state: 'known',
          projects: [{ project_id: 'a1b2c3d4e', created: 'x' }],
          cut: false,
        },
      }),
    ).toBe(false);
  });

  it('gives a full room a null figure only', () => {
    expect(parses({ ...full(), room: { state: 'ok', required_bytes: 1, room_bytes: null } })).toBe(
      false,
    );
    expect(
      parses({ ...full(), room: { state: 'full', required_bytes: 1, room_bytes: null } }),
    ).toBe(true);
  });

  it('reads the account id query strictly', () => {
    expect(historyContinuePreflightQuerySchema.parse({ account_id: '7' })).toEqual({
      account_id: 7,
    });
    expect(historyContinuePreflightQuerySchema.parse({ account_id: '2147483647' }).account_id).toBe(
      2_147_483_647,
    );
    for (const bad of [
      { account_id: '0' },
      { account_id: '07' },
      { account_id: '-1' },
      { account_id: '1.5' },
      { account_id: '2147483648' },
      {},
      { account_id: '1', parent: 'x' },
    ]) {
      expect(historyContinuePreflightQuerySchema.safeParse(bad).success, JSON.stringify(bad)).toBe(
        false,
      );
    }
  });

  it('gives the archive page header an optional nullable account id', () => {
    const header = {
      uuid: UUID,
      title: 't',
      title_cut: false,
      created: null,
      updated: null,
      messages: 0,
      artifacts: 0,
      account: 'Account three',
      archive_format: 2,
      entries: [],
      entries_cut: false,
    };
    expect(historyArchiveHeaderSchema.safeParse(header).success).toBe(true);
    expect(historyArchiveHeaderSchema.parse({ ...header, account_id: null }).account_id).toBe(null);
    expect(historyArchiveHeaderSchema.parse({ ...header, account_id: 3 }).account_id).toBe(3);
    expect(historyArchiveHeaderSchema.safeParse({ ...header, account_id: 0 }).success).toBe(false);
    expect(historyArchiveHeaderSchema.safeParse({ ...header, account_id: '3' }).success).toBe(
      false,
    );
  });

  it('keeps the agents history_continue mark', () => {
    const agent = {
      id: 'claude-code',
      display_name: 'Claude Code',
      capabilities: { resume: true, skip_permissions: true },
    };
    expect(agentTypeSchema.parse({ ...agent, history_continue: true }).history_continue).toBe(true);
    expect(agentTypeSchema.parse(agent)).not.toHaveProperty('history_continue');
    expect(agentTypeSchema.safeParse({ ...agent, history_continue: false }).success).toBe(false);
  });

  it('names the over-size trust record as its own reason', () => {
    expect(HISTORY_CONTINUE_UNKNOWN).toContain('trust_too_large');
    expect(HISTORY_CONTINUE_UNKNOWN).toHaveLength(16);
    expect(
      parses({ ...full(), folder_trust: { state: 'unknown', reason: 'trust_too_large' } }),
    ).toBe(true);
  });
});
