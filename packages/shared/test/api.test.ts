import { describe, expect, it } from 'vitest';
import {
  FORK_PROTOCOL_VERSION,
  SELF_PROTOCOL,
  agentModeSchema,
  agentModelSchema,
  agentSettingsRequestSchema,
  agentSettingsSchema,
  agentSignalRequestSchema,
  agentTypeSchema,
  ATTACHMENT_LIMITS,
  pasteImageRequestSchema,
  pasteImageResponseSchema,
  continuePromptRefusal,
  continueTemplate,
  DEFAULT_AUTO_CONTINUE_TEMPLATE,
  createSessionRequestSchema,
  compilationCapabilitiesResponseSchema,
  compilationFailureSchema,
  compilationModeRequestSchema,
  compilationRunResponseSchema,
  compilationSettingsResponseSchema,
  updateCompilationSettingsRequestSchema,
  diffResponseSchema,
  diffStatusSchema,
  editorTabRefSchema,
  errorResponseSchema,
  hostInfoSchema,
  fileResponseSchema,
  logResponseSchema,
  latexSynctexRequestSchema,
  latexSynctexResponseSchema,
  profileSettingsSchema,
  DEFAULT_TRANSCRIPT_RETENTION_DAYS,
  MAX_TRANSCRIPT_RETENTION_DAYS,
  PROTOCOL_VERSION,
  PROMPT_ANSWER_ERROR_CODES,
  promptAnswerRequestSchema,
  promptAnswerResponseSchema,
  TRANSCRIPT_SUBSCRIPTION_LIMIT,
  puddlangSpawnSchema,
  sessionEnvResponseSchema,
  sessionPromptSchema,
  sessionSchema,
  sessionStatusSchema,
  showCommitResponseSchema,
  treeResponseSchema,
  transferEntryRequestSchema,
  uiStateSnapshotSchema,
  uploadResponseSchema,
  tabRefSchema,
  wsClientMessageSchema,
  wsServerMessageSchema,
} from '../src/index.js';

describe('shared API schemas', () => {
  it('declares the application minor of upstream and the fork counter beside it', () => {
    expect(PROTOCOL_VERSION).toEqual({ major: 28, minor: 46 });
    expect(SELF_PROTOCOL).toEqual({ major: 28, minor: 46, fork: FORK_PROTOCOL_VERSION });
  });

  it('reads and replaces a stored model and effort as a whole (fork 64)', () => {
    const request = { model: 'sonnet', effort: 'high' };
    expect(agentSettingsRequestSchema.parse(request)).toEqual(request);
    // Null clears either to the agent's own default. Both keys are required, so
    // a body can never leave one unchanged by leaving it out.
    expect(agentSettingsRequestSchema.parse({ model: null, effort: null })).toEqual({
      model: null,
      effort: null,
    });
    for (const body of [
      {},
      { model: 'sonnet' },
      { effort: 'high' },
      { model: '-p', effort: null },
      { model: null, effort: 'auto' },
      { model: null, effort: null, extra: 1 },
    ])
      expect(agentSettingsRequestSchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
    const reply = {
      model: null,
      effort: 'max',
      choose: 'available',
      launch_options: { models: [{ value: 'sonnet', label: 'Sonnet' }], efforts: ['max'] },
    };
    expect(agentSettingsSchema.parse(reply)).toEqual(reply);
    for (const choose of ['agent_unsupported', 'runtime_outdated'])
      expect(agentSettingsSchema.parse({ model: null, effort: null, choose }).choose).toBe(choose);
    expect(
      agentSettingsSchema.safeParse({ model: null, effort: null, choose: 'maybe' }).success,
    ).toBe(false);
  });

  it('accepts a model name or alias and a known effort, and nothing that reads as an option (fork 63)', () => {
    const base = { project_id: 'a1b2c3d4e5', account_id: 1 };
    for (const model of ['sonnet', 'opus[1m]', 'claude-opus-5-5', 'A.b_c-1'])
      expect(createSessionRequestSchema.parse({ ...base, model }).model, model).toBe(model);
    const refused = ['-p', '--model', 'son net', 'a\nb', 'a\tb', '', ' sonnet', 'a'.repeat(101)];
    for (const model of refused)
      expect(createSessionRequestSchema.safeParse({ ...base, model }).success, model).toBe(false);
    for (const effort of ['low', 'medium', 'high', 'xhigh', 'max'])
      expect(createSessionRequestSchema.parse({ ...base, effort }).effort).toBe(effort);
    // `ultracode` is a typed /effort level, not one `claude --effort` lists.
    for (const effort of ['auto', 'HIGH', '', 'extreme', 'ultracode', null])
      expect(
        createSessionRequestSchema.safeParse({ ...base, effort }).success,
        String(effort),
      ).toBe(false);
    expect(agentModelSchema.safeParse('x'.repeat(100)).success).toBe(true);
    // Older daemons omit the catalogue, and an agent without one offers no pickers.
    const agent = {
      id: 'a',
      display_name: 'A',
      capabilities: { resume: true, skip_permissions: true },
    };
    expect(agentTypeSchema.parse(agent)).not.toHaveProperty('launch_options');
    const catalogue = { models: [{ value: 'sonnet', label: 'Sonnet' }], efforts: ['high'] };
    expect(
      agentTypeSchema.parse({ ...agent, launch_options: catalogue }).launch_options?.efforts,
    ).toEqual(['high']);
    // Null on a session row means the agent's own default.
    expect(
      sessionSchema.shape.agent_model.parse(null) === null &&
        sessionSchema.shape.agent_effort.parse(undefined) === undefined,
    ).toBe(true);
  });

  it('pastes into uploads/ only when asked, and reports a tracked uploads folder (fork 62)', () => {
    const image = { mime: 'image/png', data: 'aGVsbG8=' };
    expect(pasteImageRequestSchema.parse(image)).toEqual(image);
    for (const destination of ['pastes', 'uploads'] as const)
      expect(pasteImageRequestSchema.parse({ ...image, destination }).destination).toBe(
        destination,
      );
    for (const destination of ['', 'Uploads', '../uploads', 'artifacts', null, 1])
      expect(pasteImageRequestSchema.safeParse({ ...image, destination }).success).toBe(false);
    expect(pasteImageResponseSchema.parse({ path: 'uploads/image.png' })).toEqual({
      path: 'uploads/image.png',
    });
    expect(
      pasteImageResponseSchema.parse({ path: 'uploads/image.png', uploads_tracked: true })
        .uploads_tracked,
    ).toBe(true);
    const upload = uploadResponseSchema.parse({
      files: [{ path: 'uploads/a.pdf', size: 1 }],
      uploads_tracked: false,
    });
    expect(upload.uploads_tracked).toBe(false);
    expect(ATTACHMENT_LIMITS).toEqual({
      fileBytes: 64 * 1024 * 1024,
      requestBytes: 128 * 1024 * 1024,
      files: 20,
      nameBytes: 120,
    });
  });

  it('subscribes to a transcript and carries its hints with the session only', () => {
    for (const t of ['subscribe-transcript', 'unsubscribe-transcript'])
      expect(wsClientMessageSchema.parse({ t, session: 'x' })).toEqual({ t, session: 'x' });
    expect(
      wsClientMessageSchema.safeParse({ t: 'subscribe-transcript', session: 'x'.repeat(129) })
        .success,
    ).toBe(false);
    expect(wsClientMessageSchema.safeParse({ t: 'subscribe-transcript' }).success).toBe(false);
    expect(wsServerMessageSchema.parse({ t: 'transcript-changed', session: 'x' })).toEqual({
      t: 'transcript-changed',
      session: 'x',
    });
    for (const reason of ['truncated', 'replaced', 'missing'])
      expect(wsServerMessageSchema.parse({ t: 'transcript-reset', session: 'x', reason })).toEqual({
        t: 'transcript-reset',
        session: 'x',
        reason,
      });
    expect(
      wsServerMessageSchema.safeParse({ t: 'transcript-reset', session: 'x', reason: 'other' })
        .success,
    ).toBe(false);
    expect(TRANSCRIPT_SUBSCRIPTION_LIMIT).toBe(16);
  });

  it('answers each transcript subscription with one reply that names the session', () => {
    expect(wsServerMessageSchema.parse({ t: 'transcript-subscribed', session: 'x' })).toEqual({
      t: 'transcript-subscribed',
      session: 'x',
    });
    for (const reason of ['busy', 'refused'])
      expect(
        wsServerMessageSchema.parse({ t: 'transcript-unavailable', session: 'x', reason }),
      ).toEqual({ t: 'transcript-unavailable', session: 'x', reason });
    expect(
      wsServerMessageSchema.safeParse({ t: 'transcript-unavailable', session: 'x' }).success,
    ).toBe(false);
    expect(
      wsServerMessageSchema.safeParse({ t: 'transcript-unavailable', session: 'x', reason: 'gone' })
        .success,
    ).toBe(false);
  });

  it('keeps auto-continue off by default with an optional continue message', () => {
    const settings = profileSettingsSchema.parse({});
    expect(settings.autoContinue).toBe(false);
    expect(settings.autoContinueTemplate).toBeUndefined();
    expect(profileSettingsSchema.parse({ autoContinue: true }).autoContinue).toBe(true);
    for (const value of ['true', 1, null]) {
      expect(profileSettingsSchema.safeParse({ autoContinue: value }).success).toBe(false);
    }
    expect(profileSettingsSchema.parse({ autoContinueTemplate: '' }).autoContinueTemplate).toBe('');
    expect(profileSettingsSchema.safeParse({ autoContinueTemplate: 5 }).success).toBe(false);
    // Neutral: what a person types after a limit. It says nothing about accounts.
    expect(DEFAULT_AUTO_CONTINUE_TEMPLATE).toBe('Continue.');
    expect(continuePromptRefusal(DEFAULT_AUTO_CONTINUE_TEMPLATE)).toBeNull();
  });

  it('reads an absent or retired default continue message as the current default', () => {
    const retired =
      'This session moved to another account because the previous one reached its usage limit. Continue from where you stopped.';
    expect(continueTemplate(undefined)).toBe('Continue.');
    // "Reset to default" saved the default's text, so an older profile holds it literally.
    expect(continueTemplate(retired)).toBe('Continue.');
    // Only the exact text: anything the owner changed is his own.
    expect(continueTemplate(`${retired} `)).toBe(`${retired} `);
    expect(continueTemplate(retired.toLowerCase())).toBe(retired.toLowerCase());
    expect(continueTemplate('Keep going.')).toBe('Keep going.');
    expect(continueTemplate('')).toBe('');
  });

  it('refuses a continue message whose first non-blank character is a dash', () => {
    for (const text of ['-x', '  --resume', '\n-']) {
      expect(continuePromptRefusal(text)).toMatch(/cannot start with "-"/);
    }
    for (const text of ['', '   ', 'Continue - please', 'a-']) {
      expect(continuePromptRefusal(text)).toBeNull();
    }
  });

  it('keeps shared agent config off by default and accepts only booleans', () => {
    expect(profileSettingsSchema.parse({}).sharedAgentConfig).toBe(false);
    for (const value of [true, false]) {
      expect(profileSettingsSchema.parse({ sharedAgentConfig: value }).sharedAgentConfig).toBe(
        value,
      );
    }
    for (const value of ['true', 1, null]) {
      expect(profileSettingsSchema.safeParse({ sharedAgentConfig: value }).success).toBe(false);
    }
  });

  it('keeps the past-chat search skill on by default and accepts only booleans (fork 92)', () => {
    expect(profileSettingsSchema.parse({}).historySkill).toBe(true);
    expect(profileSettingsSchema.parse({ historySkill: false }).historySkill).toBe(false);
    expect(profileSettingsSchema.parse({ historySkill: true }).historySkill).toBe(true);
    for (const value of ['no', 'true', 1, null]) {
      expect(profileSettingsSchema.safeParse({ historySkill: value }).success).toBe(false);
    }
  });

  it('carries the optional host platform and Windows build, and still reads older replies', () => {
    const windows = hostInfoSchema.parse({
      username: 'a',
      hostname: 'h',
      home: 'C:\\Users\\a',
      platform: 'win32',
      osBuild: 26200,
    });
    expect(windows).toMatchObject({ platform: 'win32', osBuild: 26200 });
    expect(hostInfoSchema.parse({ username: 'a', hostname: 'h', home: '/home/a' })).toEqual({
      username: 'a',
      hostname: 'h',
      home: '/home/a',
    });
    expect(() =>
      hostInfoSchema.parse({ username: 'a', hostname: 'h', home: '/', osBuild: -1 }),
    ).toThrow();
  });

  it('carries the Windows file refusals in the ordinary error envelope', () => {
    for (const [code, details] of [
      ['invalid_name', undefined],
      ['path_busy', { cause: 'EBUSY' }],
      ['source_not_removed', { cause: 'EPERM' }],
      ['source_stranded', { cause: 'EEXIST', probe: 'D:\\a.puddle-move-1-00ff00ff' }],
    ] as const) {
      const parsed = errorResponseSchema.parse({
        error: { code, message: 'x', ...(details ? { details } : {}) },
      });
      expect(parsed.error).toMatchObject({ code, ...(details ? { details } : {}) });
    }
  });

  it('carries unsafe_repository and the open-handle worktree_busy in the error envelope', () => {
    const unsafe = errorResponseSchema.parse({
      error: {
        code: 'unsafe_repository',
        message: "fatal: detected dubious ownership in repository at 'C:/x/repo'",
      },
    });
    expect(unsafe.error.code).toBe('unsafe_repository');
    const busy = errorResponseSchema.parse({
      error: {
        code: 'worktree_busy',
        message: 'files in C:/x are open in another program',
        details: { cause: 'open_handle' },
      },
    });
    expect(busy.error).toMatchObject({ code: 'worktree_busy', details: { cause: 'open_handle' } });
  });

  it('carries the Windows prompt_too_long refusal in the ordinary error envelope', () => {
    const parsed = errorResponseSchema.parse({
      error: {
        code: 'prompt_too_long',
        message:
          'on a Windows host the first prompt and the launch text before it, onboarding notes ' +
          'included, must fit in 24,000 characters, because Windows limits a command line to ' +
          '32,767; shorten them by 1',
      },
    });
    expect(parsed.error.code).toBe('prompt_too_long');
  });

  it('accepts headless mode and rejects the previous scripted name', () => {
    const target = { agent: 'codex', project: 'app' };
    expect(puddlangSpawnSchema.parse({ ...target, mode: 'headless' }).mode).toBe('headless');
    expect(puddlangSpawnSchema.parse(target).mode).toBeUndefined();
    expect(agentModeSchema.parse('interactive')).toBe('interactive');
    expect(agentModeSchema.parse('headless')).toBe('headless');
    expect(agentModeSchema.safeParse('scripted').success).toBe(false);
    expect(puddlangSpawnSchema.safeParse({ ...target, mode: 'scripted' }).success).toBe(false);
  });

  it('accepts a well-formed error envelope and rejects a malformed one', () => {
    const parsed = errorResponseSchema.parse({
      error: { code: 'not_found', message: 'no such profile' },
    });
    expect(parsed.error.code).toBe('not_found');
    expect(errorResponseSchema.safeParse({ error: { message: 'x' } }).success).toBe(false);
  });

  it('profile settings default the permissions gate to off and keep unknown keys', () => {
    const s = profileSettingsSchema.parse({ theme: 'dark' });
    expect(s.allowSkipPermissions).toBe(false);
    expect((s as Record<string, unknown>).theme).toBe('dark');
  });

  it('defaults transcript retention to ten years and accepts whole days from 1 to 36500', () => {
    expect(profileSettingsSchema.parse({}).transcriptRetentionDays).toBe(3650);
    expect(DEFAULT_TRANSCRIPT_RETENTION_DAYS).toBe(3650);
    expect(MAX_TRANSCRIPT_RETENTION_DAYS).toBe(36500);
    for (const days of [1, 30, 3650, 36500]) {
      const parsed = profileSettingsSchema.parse({ transcriptRetentionDays: days });
      expect(parsed.transcriptRetentionDays).toBe(days);
    }
    for (const days of [0, -1, 36501, 1.5, '3650', null]) {
      const parsed = profileSettingsSchema.safeParse({ transcriptRetentionDays: days });
      expect(parsed.success).toBe(false);
    }
  });

  it('accepts six-digit custom host accents and keeps other CSS values out', () => {
    for (const hostColour of ['blue', '#12a6Bc', '#000000', '#ffffff', null]) {
      expect(profileSettingsSchema.parse({ hostColour }).hostColour).toBe(hostColour);
    }
    for (const hostColour of ['#abc', '#12345678', 'red; color: blue', 'url(example)', '']) {
      expect(profileSettingsSchema.safeParse({ hostColour }).success).toBe(false);
    }
  });

  it('session status is a closed enum', () => {
    expect(sessionStatusSchema.safeParse('running').success).toBe(true);
    expect(sessionStatusSchema.safeParse('paused').success).toBe(false);
  });

  it('create-session accepts optional prompt and skip flag', () => {
    const r = createSessionRequestSchema.parse({
      project_id: 'a1b2c3d4e5',
      account_id: 2,
      prompt: 'go',
    });
    expect(r.skip_permissions).toBeUndefined();
  });

  it('worktree tree/file/upload shapes accept well-formed responses', () => {
    const tree = treeResponseSchema.parse({
      path: 'src',
      entries: [
        { name: 'index.ts', type: 'file', size: 128 },
        { name: 'lib', type: 'dir', size: null },
      ],
    });
    expect(tree.entries[1]?.size).toBeNull();

    const file = fileResponseSchema.parse({
      path: 'src/index.ts',
      content: 'export {}',
      binary: false,
      size: 9,
      mtime_ms: 1000,
    });
    expect(file.binary).toBe(false);

    const upload = uploadResponseSchema.parse({ files: [{ path: 'a.png', size: 42 }] });
    expect(upload.files).toHaveLength(1);
  });

  it('diffStatus is a closed enum and diffResponse resolves base_ref nullably', () => {
    expect(diffStatusSchema.safeParse('renamed').success).toBe(true);
    expect(diffStatusSchema.safeParse('untracked').success).toBe(false);

    const diff = diffResponseSchema.parse({
      against: 'deadbeef',
      base_ref: null,
      entries: [{ path: 'a.ts', status: 'modified', old_path: null }],
    });
    expect(diff.base_ref).toBeNull();
  });

  it('log and show-commit responses carry commit summaries', () => {
    const log = logResponseSchema.parse({
      commits: [
        {
          sha: 'abc123',
          subject: 'fix: thing',
          author_name: 'A',
          author_email: 'a@example.com',
          authored_at: '2026-01-01T00:00:00.000Z',
        },
      ],
      has_more: false,
    });
    expect(log.has_more).toBe(false);

    const show = showCommitResponseSchema.parse({
      commit: {
        sha: 'abc123',
        subject: 'fix: thing',
        author_name: 'A',
        author_email: 'a@example.com',
        authored_at: '2026-01-01T00:00:00.000Z',
        body: 'longer description',
      },
      parents: ['def456'],
      files: [{ path: 'a.ts', status: 'added', old_path: null }],
    });
    expect(show.commit.body).toBe('longer description');
  });

  it('session git_summary is optional and nullable', () => {
    const base = {
      id: '11111111-1111-4111-8111-111111111111',
      project_id: 'a1b2c3d4e5',
      account_id: 1,
      worktree_path: '/tmp/wt',
      base_branch: 'main',
      branch: 'main',
      separate_branch: true,
      kind: 'agent' as const,
      agent_type: 'claude-code',
      agent_session_ref: null,
      title: null,
      status: 'running' as const,
      skip_permissions: false,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      last_activity_at: null,
    };
    expect(sessionSchema.parse(base).git_summary).toBeUndefined();
    const withSummary = sessionSchema.parse({
      ...base,
      git_summary: { ahead: 1, behind: 0, dirty_files: 3 },
    });
    expect(withSummary.git_summary).toEqual({ ahead: 1, behind: 0, dirty_files: 3 });
    expect(sessionSchema.parse({ ...base, git_summary: null }).git_summary).toBeNull();
  });

  it('session limit_reached_at is an optional, nullable timestamp', () => {
    const base = {
      id: '11111111-1111-4111-8111-111111111111',
      project_id: 'a1b2c3d4e5',
      account_id: 1,
      worktree_path: '/tmp/wt',
      base_branch: 'main',
      branch: 'main',
      separate_branch: true,
      kind: 'agent' as const,
      agent_type: 'claude-code',
      agent_session_ref: null,
      title: null,
      status: 'waiting_input' as const,
      skip_permissions: false,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      last_activity_at: null,
    };
    // An older daemon omits the field, and an older client strips it.
    expect(sessionSchema.parse(base)).not.toHaveProperty('limit_reached_at');
    expect(sessionSchema.parse({ ...base, limit_reached_at: null }).limit_reached_at).toBeNull();
    expect(
      sessionSchema.parse({ ...base, limit_reached_at: '2026-01-01T00:05:00.000Z' })
        .limit_reached_at,
    ).toBe('2026-01-01T00:05:00.000Z');
    for (const value of ['yesterday', 0, true])
      expect(() => sessionSchema.parse({ ...base, limit_reached_at: value })).toThrow();
  });

  it('session pending_prompt is optional: absent is unknown, null is none open (fork 60)', () => {
    const base = {
      id: '11111111-1111-4111-8111-111111111111',
      project_id: 'a1b2c3d4e5',
      account_id: 1,
      worktree_path: '/tmp/wt',
      base_branch: 'main',
      branch: 'main',
      separate_branch: true,
      kind: 'agent' as const,
      agent_type: 'claude-code',
      agent_session_ref: null,
      title: null,
      status: 'waiting_input' as const,
      skip_permissions: false,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      last_activity_at: null,
    };
    const prompt = {
      id: '22222222-2222-4222-8222-222222222222',
      opened_at: '2026-01-01T00:05:00.000Z',
      kind: 'permission' as const,
      tool_name: 'Bash',
      input_sha256: 'a'.repeat(64),
      input_bytes: 30,
      preview: { tool: 'Bash', command: 'npm test' },
    };
    expect(sessionSchema.parse(base)).not.toHaveProperty('pending_prompt');
    expect(sessionSchema.parse({ ...base, pending_prompt: null }).pending_prompt).toBeNull();
    expect(sessionSchema.parse({ ...base, pending_prompt: prompt }).pending_prompt).toEqual(prompt);
    // The owner's private fields never reach a session row.
    const owner = { ...prompt, segment_id: prompt.id, fingerprint: 'npm test' };
    expect(sessionPromptSchema.parse(owner)).toEqual(prompt);
    // A kind a later daemon adds reads as a notice, which offers no answer.
    expect(sessionPromptSchema.parse({ ...prompt, kind: 'plan' }).kind).toBe('notice');
    for (const preview of [{ command: 'x'.repeat(1025) }, { tool: 'x'.repeat(129) }])
      expect(sessionPromptSchema.safeParse({ ...prompt, preview }).success).toBe(false);
    expect(sessionPromptSchema.safeParse({ ...prompt, input_sha256: 'A'.repeat(64) }).success).toBe(
      false,
    );
  });

  it('answers a pending prompt with its id and a plain choice only (fork 61)', () => {
    const body = { prompt_id: '22222222-2222-4222-8222-222222222222', choice: 'approve' };
    expect(promptAnswerRequestSchema.parse(body)).toEqual(body);
    expect(promptAnswerRequestSchema.parse({ ...body, choice: 'deny' }).choice).toBe('deny');
    for (const bad of [
      { ...body, choice: 'always' },
      { ...body, choice: '1' },
      { ...body, prompt_id: 'x' },
      { choice: 'approve' },
      { ...body, keys: '1' },
    ])
      expect(promptAnswerRequestSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    expect(promptAnswerResponseSchema.parse({ sent: true })).toEqual({ sent: true });
    expect(promptAnswerResponseSchema.safeParse({ sent: false }).success).toBe(false);
    expect([...PROMPT_ANSWER_ERROR_CODES].sort()).toEqual([
      'prompt_changed',
      'prompt_not_on_screen',
      'prompt_uncertain',
      'prompt_unchecked',
      'prompt_unsupported',
    ]);
  });

  it('carries agent-prompt with the session and an optional pending_prompt (fork 60)', () => {
    const session = '11111111-1111-4111-8111-111111111111';
    expect(wsServerMessageSchema.parse({ t: 'agent-prompt', session })).toEqual({
      t: 'agent-prompt',
      session,
    });
    expect(
      wsServerMessageSchema.parse({ t: 'agent-prompt', session, pending_prompt: null }),
    ).toEqual({ t: 'agent-prompt', session, pending_prompt: null });
    const pending_prompt = {
      id: '22222222-2222-4222-8222-222222222222',
      opened_at: '2026-01-01T00:05:00.000Z',
      kind: 'notice' as const,
      preview: {},
    };
    expect(wsServerMessageSchema.parse({ t: 'agent-prompt', session, pending_prompt })).toEqual({
      t: 'agent-prompt',
      session,
      pending_prompt,
    });
    expect(wsServerMessageSchema.safeParse({ t: 'agent-prompt' }).success).toBe(false);
  });

  it('ui-state defaults active_editor_tab to null and explorer_open to true', () => {
    const state = uiStateSnapshotSchema.parse({});
    expect(state.active_editor_tab).toBeNull();
    expect(state.explorer_open).toBe(true);

    const withTab = uiStateSnapshotSchema.parse({
      active_editor_tab: { session: '11111111-1111-4111-8111-111111111111', path: 'a.ts' },
      explorer_open: false,
    });
    expect(withTab.explorer_open).toBe(false);
  });

  it('accepts and round-trips locked editor refs', () => {
    const tab = {
      session: '11111111-1111-4111-8111-111111111111',
      path: 'README.md',
      view: 'locked' as const,
    };
    expect(editorTabRefSchema.parse(tab)).toEqual(tab);
  });

  it('accepts optional captured env values introduced at protocol 16.2', () => {
    expect(
      sessionEnvResponseSchema.parse({
        vars: [
          { name: 'NEW_DAEMON', bytes: 5, value: 'hello' },
          { name: 'OLD_DAEMON', bytes: 5 },
        ],
      }),
    ).toEqual({
      vars: [
        { name: 'NEW_DAEMON', bytes: 5, value: 'hello' },
        { name: 'OLD_DAEMON', bytes: 5 },
      ],
    });
  });

  it('validates cross-filetree transfers', () => {
    expect(
      transferEntryRequestSchema.parse({
        operation: 'copy',
        source: {
          session_id: '11111111-1111-4111-8111-111111111111',
          root: '/source',
        },
        from: 'docs/readme.md',
        to: 'imported/readme.md',
      }),
    ).toEqual({
      operation: 'copy',
      source: {
        session_id: '11111111-1111-4111-8111-111111111111',
        root: '/source',
      },
      from: 'docs/readme.md',
      to: 'imported/readme.md',
    });
  });

  it('accepts additive native conversation fields and lifecycle signals', () => {
    const base = {
      id: '11111111-1111-4111-8111-111111111111',
      project_id: 'a1b2c3d4e5',
      account_id: 2,
      worktree_path: '/repo',
      base_branch: 'main',
      branch: 'topic',
      separate_branch: true,
      kind: 'agent',
      agent_type: 'codex',
      agent_session_ref: 'thread-1',
      title: null,
      status: 'running',
      skip_permissions: false,
      created_at: '2026-08-22T00:00:00.000Z',
      updated_at: '2026-08-22T00:00:00.000Z',
      last_activity_at: null,
    };
    expect(
      sessionSchema.parse({
        ...base,
        conversation_id: 3,
        parent_conversation_id: 2,
        conversation_missing: true,
        branch_owner: false,
        native_sync: 'fallback',
      }),
    ).toMatchObject({ conversation_id: 3, parent_conversation_id: 2, native_sync: 'fallback' });
    expect(
      agentSignalRequestSchema.parse({
        nonce: '1234567890abcdef',
        event: 'session_start',
        agent_session_ref: 'thread-2',
        cwd: '/repo',
        source: 'fork',
        parent_agent_session_ref: 'thread-1',
      }),
    ).toMatchObject({ event: 'session_start', source: 'fork' });
  });

  it('validates generic compilation and LaTeX navigation contracts', () => {
    const source = {
      session: '11111111-1111-4111-8111-111111111111',
      path: 'docs/paper.tex',
    };
    expect(
      compilationCapabilitiesResponseSchema.parse({
        providers: [
          {
            id: 'latex',
            display_name: 'LaTeX',
            extensions: ['tex'],
            input_extensions: ['tex', 'bib', 'sty', 'cls', 'bst'],
            available: true,
            executor: 'latexmk',
            eager: true,
          },
        ],
      }).providers[0]?.input_extensions,
    ).toContain('bib');
    expect(compilationModeRequestSchema.parse({ source, mode: 'eager' }).mode).toBe('eager');
    expect(
      updateCompilationSettingsRequestSchema.parse({
        source,
        profile_id: 'aaaaaaaaaa',
        project_id: '1111111111',
        mode: 'eager',
        command: 'latexmk -outdir={{output_dir}} {{source}}',
      }).command,
    ).toContain('latexmk');
    expect(
      compilationSettingsResponseSchema.parse({
        provider: 'latex',
        display_name: 'LaTeX',
        file_type: 'tex',
        file_path: '/repo/docs/paper.tex',
        variables: [{ placeholder: '{{source}}', description: 'Source document' }],
        commands: [
          {
            mode: 'on_demand',
            run_when: 'when_clicked',
            default_command: 'latexmk {{source}}',
            override_command: null,
          },
        ],
      }).commands[0]?.run_when,
    ).toBe('when_clicked');
    expect(
      compilationFailureSchema.parse({
        message: 'build failed',
        output: 'paper.tex:9: Undefined control sequence.',
        diagnostics: [
          {
            source,
            severity: 'error',
            message: 'Undefined control sequence.',
            line: 9,
          },
        ],
      }).diagnostics?.[0]?.line,
    ).toBe(9);
    expect(
      compilationRunResponseSchema.parse({
        provider: 'latex',
        executor: 'latexmk',
        revision: 2,
        source,
        artifacts: [
          {
            role: 'preview',
            media_type: 'application/pdf',
            file: { ...source, path: 'paper.pdf', root: '/state/latex/current' },
          },
        ],
        navigation: { kind: 'synctex' },
      }).artifacts[0]?.role,
    ).toBe('preview');
    const inverse = latexSynctexRequestSchema.parse({
      ...source,
      path: 'paper.pdf',
      root: '/state/latex/current',
      page: 1,
      x: 72,
      y: 144,
    });
    expect(inverse.page).toBe(1);
    expect(latexSynctexResponseSchema.parse({ ...source, line: 12, column: 3 }).line).toBe(12);
  });

  it('ws client messages discriminate on t and validate term ids', () => {
    expect(
      wsClientMessageSchema.parse({ t: 'attach', session: 'x', term: 'agent', cols: 80, rows: 24 })
        .t,
    ).toBe('attach');
    expect(wsClientMessageSchema.safeParse({ t: 'attach', term: 'agent' }).success).toBe(false);
    expect(
      wsClientMessageSchema.safeParse({ t: 'stdin', session: 'x', term: 'nope', data: 'y' })
        .success,
    ).toBe(false);
  });

  it('attaches as an observer with no size, and never with half a size', () => {
    const observe = { t: 'attach', session: 'x', term: 'agent', observe: true };
    expect(wsClientMessageSchema.parse(observe)).toEqual(observe);
    // A sized attach still claims the PTY's geometry exactly as before fork 56.
    const sized = wsClientMessageSchema.parse({
      t: 'attach',
      session: 'x',
      term: 'agent',
      cols: 80,
      rows: 24,
    });
    expect(sized).toEqual({ t: 'attach', session: 'x', term: 'agent', cols: 80, rows: 24 });
    for (const refused of [
      { t: 'attach', session: 'x', term: 'agent' },
      { t: 'attach', session: 'x', term: 'agent', cols: 80 },
      { t: 'attach', session: 'x', term: 'agent', observe: true, cols: 80, rows: 24 },
      { t: 'attach', session: 'x', term: 'agent', observe: false, cols: 80, rows: 24 },
    ])
      expect(wsClientMessageSchema.safeParse(refused).success).toBe(false);
  });

  it('carries the PTY size on a replay when the daemon knows it', () => {
    const replay = { t: 'replay', session: 'x', term: 'agent', data: 'screen' };
    expect(wsServerMessageSchema.parse(replay)).toEqual(replay);
    expect(wsServerMessageSchema.parse({ ...replay, cols: 132, rows: 43 })).toEqual({
      ...replay,
      cols: 132,
      rows: 43,
    });
    expect(wsServerMessageSchema.safeParse({ ...replay, cols: 132 }).success).toBe(false);
    expect(wsServerMessageSchema.safeParse({ ...replay, cols: 1, rows: 43 }).success).toBe(false);
  });

  it('round-trips a terminal tab with and without its view', () => {
    const session = '11111111-1111-4111-8111-111111111111';
    for (const tab of [
      { type: 'terminal', session },
      { type: 'terminal', session, view: 'chat' },
      { type: 'terminal', session, view: 'terminal' },
    ])
      expect(tabRefSchema.parse(tab)).toEqual(tab);
    expect(tabRefSchema.safeParse({ type: 'terminal', session, view: 'preview' }).success).toBe(
      false,
    );
    // The editor's own view field is untouched by the terminal one.
    expect(
      tabRefSchema.parse({ type: 'editor', tab: { session, path: 'a.md', view: 'preview' } }),
    ).toEqual({ type: 'editor', tab: { session, path: 'a.md', view: 'preview' } });
    const tree = {
      kind: 'leaf',
      id: 'leaf',
      tabs: [{ type: 'terminal', session, view: 'chat' }],
      activeKey: `term:${session}`,
      previewKey: null,
    };
    expect(uiStateSnapshotSchema.parse({ layout_tree: tree }).layout_tree).toEqual(tree);
  });
});
