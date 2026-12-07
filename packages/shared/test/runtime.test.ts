import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  RUNTIME_PROTOCOL_VERSION,
  compatibleRuntimeProtocol,
  runtimeRequestSchema,
  runtimeLaunchSchema,
  parseRuntimeMessage,
  runtimeTurnResultSchema,
  RUNTIME_LIMITS,
  runtimeCaptureSchema,
  runtimeEnvDeltaSchema,
  runtimeRetainedEventSchema,
  runtimeAttentionSchema,
  runtimeLimitSchema,
  runtimePromptSchema,
  runtimeAgentStateSchema,
  runtimeStateSchema,
} from '../src/index.js';

const placement = { segment_id: randomUUID(), session_id: randomUUID() };

describe('private runtime protocol', () => {
  it('bounds current attention identity and fences preview reads to a placement', () => {
    const attention = {
      id: randomUUID(),
      segment_id: randomUUID(),
      reason: 'waiting_input',
      created_at: new Date().toISOString(),
    };
    expect(runtimeAttentionSchema.safeParse(attention).success).toBe(true);
    expect(
      runtimeAttentionSchema.safeParse({ ...attention, created_at: 'yesterday' }).success,
    ).toBe(false);
    const request = {
      t: 'attention-preview',
      id: randomUUID(),
      sequence: 1,
      placement,
      attention_id: attention.id,
    };
    expect(runtimeRequestSchema.safeParse(request).success).toBe(true);
    expect(runtimeRequestSchema.safeParse({ ...request, placement: undefined }).success).toBe(
      false,
    );
    expect(runtimeRequestSchema.safeParse({ ...request, attention_id: 'any' }).success).toBe(false);
  });
  it('carries an optional usage limit that older owners simply omit', () => {
    const limit = {
      id: randomUUID(),
      segment_id: randomUUID(),
      observed_at: new Date().toISOString(),
      source: 'hook',
    };
    expect(runtimeLimitSchema.parse(limit)).toEqual(limit);
    expect(runtimeLimitSchema.safeParse({ ...limit, observed_at: 'yesterday' }).success).toBe(
      false,
    );
    expect(runtimeLimitSchema.safeParse({ ...limit, id: 'any' }).success).toBe(false);
    // A source a later owner adds reads as the weakest, which never drives a switch.
    expect(runtimeLimitSchema.parse({ ...limit, source: 'future_source' }).source).toBe('screen');
    const runtime = randomUUID();
    const older = {
      identity: {
        runtime_id: runtime,
        incarnation: randomUUID(),
        launch_id: randomUUID(),
        profile_id: 'a1b2c3d4e5',
        project_id: 'f6a7b8c9d0',
        session_id: randomUUID(),
        canonical_worktree_path: '/srv/project',
      },
      build: 'older-owner',
      protocol: { major: 1, minor: 2 },
      state: 'running',
      terminals: [],
      event_cursor: 4,
      command_cursor: 1,
      persistence_pending: false,
      journal: { cursor: 4, acknowledged: 4, lost_through: 0, persistence_pending: false },
      agent: {
        provider: 'claude-code',
        native_sync: 'full',
        status: 'waiting_input',
        agent_session_ref: null,
        control_ready: true,
        sidecar_pids: [],
        hidden_ports: [],
      },
      turn: null,
      environment: { enabled: true, count: 0 },
      attention: null,
      binding: null,
      history: {
        current: { id: runtime, start_cursor: 0, agent_session_ref: null },
        pending_checkpoints: 0,
        gap: false,
      },
    };
    // An owner from before limit events parses exactly as it did.
    expect(runtimeStateSchema.parse(older)).toEqual(older);
    const newer = {
      ...older,
      agent: { ...older.agent, limit_events: 1 },
      limit: { ...limit, segment_id: runtime },
    };
    expect(runtimeStateSchema.parse(newer)).toEqual(newer);
    expect(runtimeStateSchema.parse({ ...newer, limit: null }).limit).toBeNull();
    expect(
      runtimeStateSchema.safeParse({ ...newer, agent: { ...newer.agent, limit_events: 2 } })
        .success,
    ).toBe(false);
    expect(parseRuntimeMessage({ t: 'limit-state', cursor: 5, limit })).toEqual({
      t: 'limit-state',
      cursor: 5,
      limit,
    });
    expect(parseRuntimeMessage({ t: 'limit-state', cursor: 6, limit: null })).toMatchObject({
      limit: null,
    });
  });
  it('carries an optional open prompt that older owners simply omit', () => {
    const runtime = randomUUID();
    const prompt = {
      id: randomUUID(),
      segment_id: runtime,
      opened_at: new Date().toISOString(),
      kind: 'permission',
      tool_name: 'Bash',
      input_sha256: 'a'.repeat(64),
      input_bytes: 20,
      preview: { tool: 'Bash', command: 'ls -la' },
      fingerprint: 'ls -la',
    };
    expect(runtimePromptSchema.parse(prompt)).toEqual(prompt);
    expect(runtimePromptSchema.safeParse({ ...prompt, id: 'any' }).success).toBe(false);
    expect(runtimePromptSchema.safeParse({ ...prompt, opened_at: 'now' }).success).toBe(false);
    expect(runtimePromptSchema.safeParse({ ...prompt, input_sha256: 'x' }).success).toBe(false);
    // The preview keeps the signal's bounds: at most 2 KiB of preview text together.
    const preview = { command: 'a'.repeat(1024), paths: 'b'.repeat(1024), target: 'c' };
    expect(runtimePromptSchema.safeParse({ ...prompt, preview }).success).toBe(false);
    const fingerprint = 'x'.repeat(121);
    expect(runtimePromptSchema.safeParse({ ...prompt, fingerprint }).success).toBe(false);
    // A kind a later owner adds reads as a notice, which offers no answer.
    expect(runtimePromptSchema.parse({ ...prompt, kind: 'future_kind' }).kind).toBe('notice');
    const notice = {
      id: randomUUID(),
      segment_id: runtime,
      opened_at: new Date().toISOString(),
      kind: 'notice',
      preview: {},
    };
    expect(runtimePromptSchema.parse(notice)).toEqual(notice);
    const older = {
      identity: {
        runtime_id: runtime,
        incarnation: randomUUID(),
        launch_id: randomUUID(),
        profile_id: 'a1b2c3d4e5',
        project_id: 'f6a7b8c9d0',
        session_id: randomUUID(),
        canonical_worktree_path: '/srv/project',
      },
      build: 'older-owner',
      protocol: { major: 1, minor: 2 },
      state: 'running',
      terminals: [],
      event_cursor: 4,
      command_cursor: 1,
      persistence_pending: false,
      journal: { cursor: 4, acknowledged: 4, lost_through: 0, persistence_pending: false },
      agent: {
        limit_events: 1,
        provider: 'claude-code',
        native_sync: 'full',
        status: 'waiting_input',
        agent_session_ref: null,
        control_ready: true,
        sidecar_pids: [],
        hidden_ports: [],
      },
      turn: null,
      environment: { enabled: true, count: 0 },
      attention: null,
      limit: null,
      binding: null,
      history: {
        current: { id: runtime, start_cursor: 0, agent_session_ref: null },
        pending_checkpoints: 0,
        gap: false,
      },
    };
    // An owner from before prompt events parses exactly as it did.
    expect(runtimeStateSchema.parse(older)).toEqual(older);
    const newer = { ...older, agent: { ...older.agent, prompt_events: 1 }, prompt };
    expect(runtimeStateSchema.parse(newer)).toEqual(newer);
    expect(runtimeStateSchema.parse({ ...newer, prompt: null }).prompt).toBeNull();
    expect(
      runtimeStateSchema.safeParse({ ...newer, agent: { ...newer.agent, prompt_events: 2 } })
        .success,
    ).toBe(false);
    expect(parseRuntimeMessage({ t: 'prompt-state', cursor: 5, prompt })).toEqual({
      t: 'prompt-state',
      cursor: 5,
      prompt,
    });
    expect(parseRuntimeMessage({ t: 'prompt-state', cursor: 6, prompt: null })).toMatchObject({
      prompt: null,
    });
  });

  it('answers a prompt once, to an owner that advertises the request (chat mode C24)', () => {
    const prompt_id = randomUUID();
    const request = {
      t: 'answer-prompt',
      id: randomUUID(),
      sequence: 3,
      placement,
      prompt_id,
      choice: 'approve',
    };
    expect(runtimeRequestSchema.parse(request)).toEqual(request);
    expect(runtimeRequestSchema.parse({ ...request, choice: 'deny' })).toMatchObject({
      choice: 'deny',
    });
    // Only the plain answers exist: never "don't ask again", never free keys.
    for (const choice of ['always', 'yes', '1', ''])
      expect(runtimeRequestSchema.safeParse({ ...request, choice }).success, choice).toBe(false);
    expect(runtimeRequestSchema.safeParse({ ...request, prompt_id: 'x' }).success).toBe(false);
    const { placement: _placement, ...unplaced } = request;
    expect(runtimeRequestSchema.safeParse(unplaced).success).toBe(false);
    for (const outcome of ['sent', 'prompt_changed', 'prompt_not_on_screen', 'prompt_unchecked'])
      expect(
        parseRuntimeMessage({ t: 'prompt-answer', id: randomUUID(), prompt_id, outcome }),
      ).toMatchObject({ t: 'prompt-answer', prompt_id, outcome });
    // An outcome this parser does not know never reads as sent.
    expect(
      parseRuntimeMessage({ t: 'prompt-answer', id: randomUUID(), prompt_id, outcome: 'later' }),
    ).toMatchObject({ outcome: 'uncertain' });
    const agent = {
      provider: 'runtime-test',
      native_sync: 'full',
      status: 'waiting_input',
      agent_session_ref: null,
      control_ready: true,
      sidecar_pids: [],
      hidden_ports: [],
      prompt_events: 1,
    };
    expect(runtimeAgentStateSchema.parse(agent)).not.toHaveProperty('prompt_answers');
    expect(runtimeAgentStateSchema.parse({ ...agent, prompt_answers: 1 }).prompt_answers).toBe(1);
    expect(runtimeAgentStateSchema.safeParse({ ...agent, prompt_answers: 2 }).success).toBe(false);
  });

  it('bounds colour reports and requires the exact placement for changes', () => {
    const request = {
      t: 'theme',
      id: randomUUID(),
      sequence: 1,
      placement,
      colours: { fg: '#123456', bg: '#abcdef' },
    };
    expect(runtimeRequestSchema.safeParse(request).success).toBe(true);
    expect(runtimeRequestSchema.safeParse({ ...request, placement: undefined }).success).toBe(
      false,
    );
    expect(
      runtimeRequestSchema.safeParse({ ...request, colours: { fg: '#fff', bg: '#000000' } })
        .success,
    ).toBe(false);
    expect(
      runtimeRequestSchema.safeParse({ ...request, colours: { fg: '\x1b]10;?', bg: '#000000' } })
        .success,
    ).toBe(false);
  });
  it('bounds private shell observations and keeps capture policy explicit', () => {
    expect(
      runtimeCaptureSchema.safeParse({ enabled: true, values: { 'BAD=NAME': 'x' } }).success,
    ).toBe(false);
    expect(
      runtimeCaptureSchema.safeParse({
        enabled: true,
        values: Object.fromEntries(Array.from({ length: 129 }, (_, i) => [`N${i}`, 'x'])),
      }).success,
    ).toBe(false);
    expect(runtimeEnvDeltaSchema.safeParse({ op: 'set', name: 'A' }).success).toBe(false);
    expect(runtimeEnvDeltaSchema.safeParse({ op: 'set', name: 'A', value: 'x\0y' }).success).toBe(
      false,
    );
    expect(runtimeEnvDeltaSchema.safeParse({ op: 'set', name: 'A', value: '' }).success).toBe(true);
    expect(
      runtimeEnvDeltaSchema.safeParse({ op: 'set', name: 'A', value: '😀'.repeat(8193) }).success,
    ).toBe(false);
    expect(
      runtimeRequestSchema.safeParse({ t: 'capture-env', id: randomUUID(), sequence: 1 }).success,
    ).toBe(false);
    expect(
      runtimeRequestSchema.safeParse({ placement, t: 'clear-env', id: randomUUID(), sequence: 1 })
        .success,
    ).toBe(true);
    expect(
      runtimeRetainedEventSchema.safeParse({
        t: 'cwd',
        cursor: 1,
        term: 'agent',
        generation: randomUUID(),
        cwd: 'relative',
      }).success,
    ).toBe(false);
  });

  it('bounds turn prompts in UTF-8 bytes and requires an explicit native identity at admission', () => {
    const request = {
      placement,
      t: 'start-turn',
      id: randomUUID(),
      sequence: 1,
      turn: 1,
      expected_ref: null,
      prompt: 'question',
    };
    expect(runtimeRequestSchema.safeParse(request).success).toBe(true);
    expect(runtimeRequestSchema.safeParse({ ...request, turn: 0 }).success).toBe(false);
    expect(runtimeRequestSchema.safeParse({ ...request, expected_ref: undefined }).success).toBe(
      false,
    );
    expect(
      runtimeRequestSchema.safeParse({
        ...request,
        prompt: '😀'.repeat(RUNTIME_LIMITS.turnPromptBytes / 2),
      }).success,
    ).toBe(false);
    expect(
      runtimeRequestSchema.safeParse({
        ...request,
        output_schema: { description: 'x'.repeat(65536) },
      }).success,
    ).toBe(false);
  });

  it('rejects contradictory or oversized turn outcomes', () => {
    const result = { turn: 1, expected_ref: null, status: 'completed', reply: 'answer' };
    expect(runtimeTurnResultSchema.safeParse(result).success).toBe(true);
    expect(runtimeTurnResultSchema.safeParse({ ...result, reply: undefined }).success).toBe(false);
    expect(runtimeTurnResultSchema.safeParse({ ...result, status: 'running' }).success).toBe(false);
    expect(runtimeTurnResultSchema.safeParse({ ...result, error: 'failed' }).success).toBe(false);
    expect(
      runtimeTurnResultSchema.safeParse({
        ...result,
        reply: '😀'.repeat(RUNTIME_LIMITS.turnReplyBytes / 2),
      }).success,
    ).toBe(false);
  });
  it('ignores future additive messages while rejecting malformed known messages', () => {
    expect(parseRuntimeMessage({ t: 'future-event', value: 'optional' })).toBeNull();
    expect(() => parseRuntimeMessage({ t: 'exit', term: 'agent' })).toThrow();
    expect(() => parseRuntimeMessage({ t: 123 })).toThrow();
  });
  it('negotiates independently of release versions and accepts additive minors', () => {
    expect(RUNTIME_PROTOCOL_VERSION).toEqual({ major: 1, minor: 2 });
    expect(compatibleRuntimeProtocol({ major: 1, minor: 0 })).toBe(true);
    expect(compatibleRuntimeProtocol({ major: 1, minor: 99 })).toBe(true);
    expect(compatibleRuntimeProtocol({ major: 2, minor: 0 })).toBe(false);
    expect(compatibleRuntimeProtocol({ major: 0, minor: 99 })).toBe(false);
  });

  it('requires both terminal generation and monotonic command sequence for input', () => {
    const request = {
      placement,
      t: 'input',
      id: randomUUID(),
      sequence: 1,
      term: 'agent',
      generation: randomUUID(),
      data: 'hello\r',
      source: 'human',
    };
    expect(runtimeRequestSchema.parse({ ...request, future_optional_field: true })).toEqual(
      request,
    );
    expect(runtimeRequestSchema.safeParse({ ...request, generation: undefined }).success).toBe(
      false,
    );
    expect(runtimeRequestSchema.safeParse({ ...request, sequence: undefined }).success).toBe(false);
    expect(runtimeRequestSchema.safeParse({ ...request, placement: undefined }).success).toBe(
      false,
    );
    expect(
      runtimeRequestSchema.safeParse({ ...request, placement: { session_id: randomUUID() } })
        .success,
    ).toBe(false);
    expect(
      runtimeRequestSchema.safeParse({ ...request, sequence: Number.MAX_SAFE_INTEGER + 1 }).success,
    ).toBe(false);
    expect(runtimeRequestSchema.safeParse({ ...request, term: '../other-runtime' }).success).toBe(
      false,
    );
  });

  it('validates a private launch without accepting application session objects as identity', () => {
    const launch = {
      format: 1,
      identity: {
        runtime_id: randomUUID(),
        incarnation: randomUUID(),
        launch_id: randomUUID(),
        profile_id: '1111111111',
        project_id: '2222222222',
        session_id: randomUUID(),
        canonical_worktree_path: '/tmp/worktree',
      },
      secret: '1'.repeat(64),
      main: {
        file: '/bin/sh',
        args: [],
        cwd: '/tmp/worktree',
        env: { PATH: '/usr/bin:/bin' },
        cols: 80,
        rows: 24,
      },
    };
    expect(runtimeLaunchSchema.parse(launch)).toEqual(launch);
    expect(
      runtimeLaunchSchema.safeParse({ ...launch, identity: { id: randomUUID() } }).success,
    ).toBe(false);
    expect(
      runtimeLaunchSchema.safeParse({ ...launch, main: { ...launch.main, cwd: 'relative' } })
        .success,
    ).toBe(false);
    expect(
      runtimeLaunchSchema.safeParse({
        ...launch,
        main: { ...launch.main, args: ['bad\0argument'] },
      }).success,
    ).toBe(false);
    expect(
      runtimeLaunchSchema.safeParse({
        ...launch,
        main: { ...launch.main, env: { 'BAD=NAME': 'x' } },
      }).success,
    ).toBe(false);
  });
});
