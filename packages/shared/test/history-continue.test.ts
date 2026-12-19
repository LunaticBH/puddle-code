import { describe, expect, it } from 'vitest';
import {
  agentTypeSchema,
  HISTORY_CONTINUE_END_CODES,
  HISTORY_CONTINUE_FEATURE,
  HISTORY_CONTINUE_LAUNCH_CODES,
  HISTORY_CONTINUE_PREFLIGHT_FEATURE,
  HISTORY_CONTINUE_STATES,
  HISTORY_CONTINUE_STEPS,
  HISTORY_CONTINUE_UNKNOWN,
  historyArchiveHeaderSchema,
  historyContinuePreflightQuerySchema,
  historyContinuePreflightSchema,
  historyContinuedSchema,
  historyContinueListSchema,
  HISTORY_CONTINUE_REFUSALS,
  historyContinueSchema,
  historyContinueStartRequestSchema,
  PROTOCOL_VERSION,
  supportsApplicationFeature,
  wsServerMessageSchema,
  type HistoryContinue,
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

describe('the continue operation names (M16c, no wire shape)', () => {
  it('names the states and the steps in order', () => {
    expect(HISTORY_CONTINUE_STATES).toEqual(['running', 'done', 'failed', 'cancelled']);
    expect(HISTORY_CONTINUE_STEPS).toEqual([
      'checking',
      'building',
      'registering',
      'recording',
      'starting',
      'removing',
    ]);
  });

  it('closes the end codes of a failed continue', () => {
    expect(HISTORY_CONTINUE_END_CODES).toEqual([
      'chat_folder_exists',
      'project_exists',
      'repo_exists',
      'invalid_parent',
      'parent_missing',
      'chat_folder_forbidden',
      'history_continue_exists',
      'storage_full',
      'storage_unavailable',
      'history_path_unsafe',
      'history_archive_changed',
      'history_archive_newer',
      'not_found',
      'history_busy',
      'history_unavailable',
      'host_maintenance',
      'continue_failed',
    ]);
    expect(new Set(HISTORY_CONTINUE_END_CODES).size).toBe(HISTORY_CONTINUE_END_CODES.length);
    expect(HISTORY_CONTINUE_END_CODES).not.toContain('history_import_running');
    expect(HISTORY_CONTINUE_END_CODES).not.toContain('history_continue_unrecorded');
  });

  it('closes the launch codes of a started continue, without the fallback', () => {
    const walked = [
      'agent_mode',
      'launch_options_unsupported',
      'account_env_unsupported',
      'agent_runtime_unsupported',
      'agent_not_installed',
      'account_logged_out',
      'agent_launch_failed',
      'skip_permissions_denied',
      'prompt_too_long',
      'not_found',
      'storage_full',
      'storage_unavailable',
      'foreign_account',
      'unknown_agent_type',
      'chat_project_shared',
      'account_required',
      'retention_unconfirmed',
      'host_maintenance',
      'host_shutting_down',
      'runtime_busy',
      'runtime_owned',
      'runtime_supervisor_unavailable',
      'runtime_boot_unknown',
      'runtime_memory_unavailable',
      'runtime_launch_failed',
      'runtime_launch_unconfirmed',
    ];
    for (const code of walked) expect(HISTORY_CONTINUE_LAUNCH_CODES).toContain(code);
    expect(HISTORY_CONTINUE_LAUNCH_CODES).toHaveLength(walked.length);
    expect(new Set(HISTORY_CONTINUE_LAUNCH_CODES).size).toBe(HISTORY_CONTINUE_LAUNCH_CODES.length);
    expect(HISTORY_CONTINUE_LAUNCH_CODES).not.toContain('launch_failed');
  });
});

const SESSION = '11111111-2222-4333-8444-555555555555';
const STARTED = '2026-12-19T10:00:00.000Z';
const ENDED = '2026-12-19T10:05:00.000Z';

/** A state of each kind that keeps every invariant. */
function operation(kind: 'running' | 'done' | 'failed' | 'cancelled'): HistoryContinue {
  const base: HistoryContinue = {
    id: '0123456789abcdef',
    uuid: UUID,
    name: 'Trip planning',
    account_id: 3,
    state: 'running',
    step: 'checking',
    built: null,
    progress: null,
    project_id: null,
    session_id: null,
    launch: null,
    error: null,
    folder_left: false,
    started_at: STARTED,
    ended_at: null,
  };
  switch (kind) {
    case 'running':
      return base;
    case 'done':
      return {
        ...base,
        state: 'done',
        step: 'starting',
        built: { parts: 3, tokens: 1_200 },
        project_id: 'a1b2c3d4e5',
        session_id: SESSION,
        launch: { state: 'started' },
        ended_at: ENDED,
      };
    case 'failed':
      return {
        ...base,
        state: 'failed',
        step: 'removing',
        error: { code: 'chat_folder_exists', status: 409 },
        ended_at: ENDED,
      };
    case 'cancelled':
      return { ...base, state: 'cancelled', step: 'removing', ended_at: ENDED };
  }
}

const valid = (value: unknown) => historyContinueSchema.safeParse(value).success;

describe('the continue operation shapes (M16d)', () => {
  it('names the minor the operation arrived in', () => {
    expect(HISTORY_CONTINUE_FEATURE).toEqual({ major: 28, minor: 86 });
    expect(supportsApplicationFeature(PROTOCOL_VERSION, HISTORY_CONTINUE_FEATURE)).toBe(true);
    expect(
      supportsApplicationFeature(
        { major: HISTORY_CONTINUE_FEATURE.major, minor: HISTORY_CONTINUE_FEATURE.minor - 1 },
        HISTORY_CONTINUE_FEATURE,
      ),
    ).toBe(false);
  });

  it('reads the start request strictly', () => {
    const ok = (value: unknown) => historyContinueStartRequestSchema.safeParse(value).success;
    expect(ok({ name: 'a', account_id: 1 })).toBe(true);
    expect(ok({ name: 'n'.repeat(100), account_id: 1 })).toBe(true);
    expect(ok({ name: 'n'.repeat(101), account_id: 1 })).toBe(false);
    expect(ok({ name: 'a\tb', account_id: 1 })).toBe(false);
    expect(ok({ name: '', account_id: 1 })).toBe(false);
    expect(ok({ name: 'a', account_id: 0 })).toBe(false);
    expect(ok({ name: 'a', account_id: '1' })).toBe(false);
    expect(ok({ name: 'a' })).toBe(false);
    for (const extra of ['parent', 'skip_permissions', 'chrome', 'first_message'])
      expect(ok({ name: 'a', account_id: 1, [extra]: true }), extra).toBe(false);
  });

  it('accepts a state of each kind that keeps the invariants', () => {
    for (const kind of HISTORY_CONTINUE_STATES)
      expect(historyContinueSchema.parse(operation(kind))).toEqual(operation(kind));
    expect(valid({ ...operation('cancelled'), folder_left: true })).toBe(true);
    expect(valid({ ...operation('failed'), folder_left: true })).toBe(true);
    // A launch that did not start may have no session row, or exactly one.
    const notStarted = { state: 'not_started', code: 'account_logged_out', status: 409 };
    expect(valid({ ...operation('done'), launch: notStarted, session_id: null })).toBe(true);
    expect(valid({ ...operation('done'), launch: { ...notStarted, login: 'unanswered' } })).toBe(
      true,
    );
    expect(
      valid({
        ...operation('done'),
        launch: { state: 'not_started', code: 'launch_failed', status: 500 },
        session_id: null,
      }),
    ).toBe(true);
    for (const step of HISTORY_CONTINUE_STEPS)
      expect(valid({ ...operation('running'), step }), step).toBe(true);
  });

  it('refuses each break of an invariant', () => {
    const breaks: [string, unknown][] = [
      ['done with no project', { ...operation('done'), project_id: null }],
      ['failed with no error', { ...operation('failed'), error: null }],
      ['running that ended', { ...operation('running'), ended_at: ENDED }],
      [
        'running with an error',
        { ...operation('running'), error: { code: 'history_busy', status: 503 } },
      ],
      ['done with no end', { ...operation('done'), ended_at: null }],
      ['failed with no end', { ...operation('failed'), ended_at: null }],
      ['done with a folder left', { ...operation('done'), folder_left: true }],
      ['running with a folder left', { ...operation('running'), folder_left: true }],
      ['done with nothing built', { ...operation('done'), built: null }],
      ['done with no launch', { ...operation('done'), launch: null, session_id: null }],
      ['done with an error', { ...operation('done'), error: { code: 'not_found', status: 404 } }],
      ['failed with a launch', { ...operation('failed'), launch: { state: 'started' } }],
      ['running with a launch', { ...operation('running'), launch: { state: 'started' } }],
      ['cancelled with a launch', { ...operation('cancelled'), launch: { state: 'started' } }],
      ['started with no session', { ...operation('done'), session_id: null }],
      ['a session with no launch', { ...operation('running'), session_id: SESSION }],
      ['failed with a project', { ...operation('failed'), project_id: 'a1b2c3d4e5' }],
      ['cancelled with a project', { ...operation('cancelled'), project_id: 'a1b2c3d4e5' }],
      [
        'cancelled with an error',
        { ...operation('cancelled'), error: { code: 'not_found', status: 404 } },
      ],
    ];
    for (const [name, value] of breaks) expect(valid(value), name).toBe(false);
  });

  it('carries progress only while it builds (V8)', () => {
    const building = { ...operation('running'), step: 'building' };
    const numbers = { bytes_read: 10, bytes_total: 100, parts: 0 };
    expect(valid({ ...building, progress: null })).toBe(true);
    expect(valid({ ...building, progress: numbers })).toBe(true);
    expect(valid({ ...operation('running'), step: 'removing', progress: null })).toBe(true);
    for (const step of ['checking', 'registering', 'recording', 'starting', 'removing'])
      expect(valid({ ...operation('running'), step, progress: numbers }), step).toBe(false);
    expect(valid({ ...operation('done'), step: 'building', progress: numbers })).toBe(false);
    for (const bad of [
      { ...numbers, bytes_read: -1 },
      { ...numbers, bytes_total: 1.5 },
      { ...numbers, parts: '1' },
      { ...numbers, extra: 1 },
      { bytes_read: 1, bytes_total: 2 },
    ])
      expect(valid({ ...building, progress: bad }), JSON.stringify(bad)).toBe(false);
  });

  it('closes the codes, the statuses and the keys of an end', () => {
    expect(
      valid({ ...operation('failed'), error: { code: 'history_import_running', status: 409 } }),
    ).toBe(false);
    for (const code of HISTORY_CONTINUE_END_CODES)
      expect(valid({ ...operation('failed'), error: { code, status: 409 } }), code).toBe(true);
    for (const status of [399, 600, 409.5])
      expect(valid({ ...operation('failed'), error: { code: 'not_found', status } })).toBe(false);
    const launch = (value: unknown) => valid({ ...operation('done'), launch: value });
    for (const code of [...HISTORY_CONTINUE_LAUNCH_CODES, 'launch_failed'])
      expect(launch({ state: 'not_started', code, status: 409 }), code).toBe(true);
    expect(launch({ state: 'not_started', code: 'history_busy', status: 503 })).toBe(false);
    expect(launch({ state: 'not_started', code: 'agent_mode', status: 399 })).toBe(false);
    expect(launch({ state: 'not_started', code: 'agent_mode', status: 600 })).toBe(false);
    expect(launch({ state: 'not_started', code: 'agent_mode', status: 400, message: 'm' })).toBe(
      false,
    );
    expect(launch({ state: 'started', message: 'm' })).toBe(false);
    expect(launch({ state: 'not_started', code: 'agent_mode', status: 400, login: 'maybe' })).toBe(
      false,
    );
    // Every object is strict: the daemon can never send a field the web does not know.
    expect(valid({ ...operation('running'), message: 'm' })).toBe(false);
    expect(valid({ ...operation('done'), built: { parts: 1, tokens: 2, bytes: 3 } })).toBe(false);
    expect(
      valid({ ...operation('failed'), error: { code: 'not_found', status: 404, message: 'm' } }),
    ).toBe(false);
    expect(valid({ ...operation('running'), id: 'ABCDEF0123456789' })).toBe(false);
    expect(valid({ ...operation('running'), id: '0123456789abcde' })).toBe(false);
  });

  it('reads the list and the continued read strictly', () => {
    const list = (value: unknown) => historyContinueListSchema.safeParse(value).success;
    expect(list({ running: null, last: null })).toBe(true);
    expect(list({ running: operation('running'), last: operation('failed') })).toBe(true);
    expect(list({ running: null, last: { ...operation('failed'), error: null } })).toBe(false);
    expect(list({ running: null })).toBe(false);
    expect(list({ running: null, last: null, older: [] })).toBe(false);
    const continued = (value: unknown) => historyContinuedSchema.safeParse(value).success;
    expect(continued({ continued: null })).toBe(true);
    expect(continued({ continued: { uuid: UUID, built_at: STARTED } })).toBe(true);
    expect(continued({ continued: { uuid: UUID, built_at: STARTED, title: 'x' } })).toBe(false);
    expect(continued({ continued: { uuid: 'nope', built_at: STARTED } })).toBe(false);
    expect(continued({})).toBe(false);
  });

  it('closes the refusals with one frozen status each', () => {
    expect(Object.isFrozen(HISTORY_CONTINUE_REFUSALS)).toBe(true);
    const table: Record<string, number> = {
      profile_scope: 403,
      not_found: 404,
      invalid_id: 400,
      invalid_chat: 400,
      invalid_query: 400,
      invalid_request: 400,
      request_too_large: 413,
      invalid_continue: 400,
      foreign_account: 400,
      unknown_agent_type: 400,
      continue_unsupported: 409,
      history_continue_running: 409,
      history_import_running: 409,
      history_continue_committed: 409,
      history_continue_unrecorded: 409,
      continue_too_many_artifacts: 409,
      project_exists: 409,
      repo_exists: 409,
      chat_folder_exists: 409,
      invalid_parent: 400,
      chat_folder_forbidden: 400,
      chat_folder_too_long: 400,
      storage_full: 507,
      storage_unavailable: 503,
      continue_room_unknown: 503,
      history_archive_changed: 503,
      history_path_unsafe: 409,
      history_unavailable: 503,
      host_maintenance: 503,
      account_env_unsupported: 409,
      agent_runtime_unsupported: 409,
      agent_not_installed: 424,
      account_logged_out: 409,
      agent_launch_failed: 409,
    };
    expect(
      Object.fromEntries(
        Object.entries(HISTORY_CONTINUE_REFUSALS).map(([code, value]) => [code, value.status]),
      ),
    ).toEqual(table);
    for (const [code, value] of Object.entries(HISTORY_CONTINUE_REFUSALS)) {
      expect(Object.isFrozen(value), code).toBe(true);
      expect(value.status).toBeGreaterThanOrEqual(400);
      expect(value.status).toBeLessThanOrEqual(599);
    }
    // The walk found no way for a continue's checks to meet these before it answers.
    for (const code of [
      'agent_mode',
      'launch_options_unsupported',
      'skip_permissions_denied',
      'prompt_too_long',
      'parent_missing',
      'history_busy',
      'history_archive_newer',
    ])
      expect(HISTORY_CONTINUE_REFUSALS, code).not.toHaveProperty(code);
  });

  it('carries the event with its five fields and no name, chat or path', () => {
    const event = {
      t: 'history-continue',
      profile_id: 'a1b2c3d4e5',
      id: '0123456789abcdef',
      state: 'running',
      step: 'building',
      progress: { bytes_read: 1, bytes_total: 2, parts: 0 },
    };
    expect(wsServerMessageSchema.parse(event)).toEqual(event);
    expect(wsServerMessageSchema.safeParse({ ...event, progress: null }).success).toBe(true);
    for (const key of ['profile_id', 'id', 'state', 'step', 'progress']) {
      const missing: Record<string, unknown> = { ...event };
      delete missing[key];
      expect(wsServerMessageSchema.safeParse(missing).success, key).toBe(false);
    }
    expect(wsServerMessageSchema.safeParse({ ...event, state: 'paused' }).success).toBe(false);
    const parsed = wsServerMessageSchema.parse({ ...event, name: 'Trip planning' });
    expect(parsed).not.toHaveProperty('name');
  });
});
