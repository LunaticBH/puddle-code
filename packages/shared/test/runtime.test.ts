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
  runtimeAssetsSchema,
  runtimeHostPathSchema,
  runtimeLifecycleSchema,
  withRuntimeHostPlatform,
  runtimeSupervisorSchema,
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
    expect(RUNTIME_PROTOCOL_VERSION).toEqual({ major: 1, minor: 3 });
    expect(compatibleRuntimeProtocol({ major: 1, minor: 0 })).toBe(true);
    expect(compatibleRuntimeProtocol({ major: 1, minor: 99 })).toBe(true);
    expect(compatibleRuntimeProtocol({ major: 2, minor: 0 })).toBe(false);
    expect(compatibleRuntimeProtocol({ major: 0, minor: 99 })).toBe(false);
  });

  it('carries a pipe challenge, its proof and an authenticated shutdown (1.3)', () => {
    const hex = 'ab'.repeat(32);
    const challenge = { t: 'challenge', id: randomUUID(), challenge: hex };
    expect(runtimeRequestSchema.safeParse(challenge).success).toBe(true);
    for (const value of ['AB'.repeat(32), 'ab'.repeat(31), 'zz'.repeat(32), '', undefined])
      expect(runtimeRequestSchema.safeParse({ ...challenge, challenge: value }).success).toBe(
        false,
      );
    expect(runtimeRequestSchema.safeParse({ ...challenge, id: 'any' }).success).toBe(false);

    const shutdown = {
      t: 'shutdown',
      id: randomUUID(),
      runtime_id: randomUUID(),
      incarnation: randomUUID(),
      secret: hex,
    };
    const parsed = runtimeRequestSchema.parse(shutdown);
    // Launch authority, never controller authority or a command sequence.
    expect(parsed).toEqual(shutdown);
    expect('sequence' in parsed).toBe(false);
    expect(runtimeRequestSchema.safeParse({ ...shutdown, secret: 'ab'.repeat(16) }).success).toBe(
      false,
    );
    expect(runtimeRequestSchema.safeParse({ ...shutdown, incarnation: undefined }).success).toBe(
      false,
    );
    expect(runtimeRequestSchema.safeParse({ ...shutdown, runtime_id: 'x' }).success).toBe(false);

    const proven = { t: 'proven', id: randomUUID(), proof: hex };
    expect(parseRuntimeMessage(proven)).toEqual(proven);
    expect(() => parseRuntimeMessage({ ...proven, proof: 'ab' })).toThrow();
    expect(() => parseRuntimeMessage({ ...proven, proof: undefined })).toThrow();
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
    // A POSIX host's launch, parsed under the POSIX rule on every OS.
    withRuntimeHostPlatform('linux', () => {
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
});

describe('runtime host paths (1.3)', () => {
  const launchAt = (worktree: string, cwd = worktree, file = '/bin/sh') => ({
    format: 1,
    identity: {
      runtime_id: randomUUID(),
      incarnation: randomUUID(),
      launch_id: randomUUID(),
      profile_id: '1111111111',
      project_id: '2222222222',
      session_id: randomUUID(),
      canonical_worktree_path: worktree,
    },
    secret: '1'.repeat(64),
    main: { file, args: [], cwd, env: {}, cols: 80, rows: 24 },
    provider: {
      id: 'claude-code',
      config_dir: worktree,
      mode: 'interactive',
      skip_permissions: false,
    },
  });
  const accepted = (platform: string, launch: unknown) =>
    withRuntimeHostPlatform(platform, () => runtimeLaunchSchema.safeParse(launch).success);
  const windows = [
    'C:\\Users\\a\\repo',
    'C:/Users/a/repo',
    'C:\\Users\\a\\repo\\',
    'C:\\Users\\name with spaces\\ünï çødé 日本語',
    '\\\\server\\share\\repo',
  ];

  it('accepts drive and UNC launches on a Windows host and refuses them on a POSIX host', () => {
    for (const path of windows) {
      const launch = launchAt(path, path, 'C:\\Program Files\\nodejs\\node.exe');
      expect(accepted('win32', launch), path).toBe(true);
      expect(accepted('linux', launch), path).toBe(false);
      expect(accepted('darwin', launch), path).toBe(false);
    }
  });

  it('refuses rooted, relative, drive-relative and device paths on a Windows host', () => {
    for (const path of [
      '/tmp/worktree',
      '\\Users\\a',
      'C:',
      'C:relative',
      'relative',
      '\\\\?\\C:\\repo',
      '\\\\.\\pipe\\repo',
      '\\\\server',
      'C:\\nul\0byte',
    ]) {
      expect(accepted('win32', launchAt(path)), JSON.stringify(path)).toBe(false);
      // Each host path field is checked on its own.
      expect(accepted('win32', launchAt('C:\\repo', path)), JSON.stringify(path)).toBe(false);
      expect(
        accepted('win32', { ...launchAt('C:\\repo'), provider: { ...launchAt(path).provider } }),
        JSON.stringify(path),
      ).toBe(false);
    }
  });

  it('keeps every POSIX launch value as before under a POSIX host', () => {
    for (const platform of ['linux', 'darwin']) {
      expect(accepted(platform, launchAt('/tmp/worktree'))).toBe(true);
      expect(accepted(platform, launchAt('/tmp/name with spaces/ünï/'))).toBe(true);
      expect(accepted(platform, launchAt('//double/rooted'))).toBe(true);
      for (const path of ['relative', './x', '', '/tmp/a\0b'])
        expect(accepted(platform, launchAt(path)), JSON.stringify(path)).toBe(false);
    }
  });

  it('applies the same rule to the helper inventory, lifecycle and retained cwd records', () => {
    const assets = { format: 1, node_path: 'C:\\Program Files\\nodejs\\node.exe', files: {} };
    const lifecycle = { event: 'session_end', cwd: 'C:\\repo', source: 'exit' };
    const cwd = { t: 'cwd', cursor: 1, term: 'agent', generation: randomUUID(), cwd: 'C:\\repo' };
    withRuntimeHostPlatform('win32', () => {
      expect(runtimeAssetsSchema.safeParse(assets).success).toBe(true);
      expect(runtimeLifecycleSchema.safeParse(lifecycle).success).toBe(true);
      expect(runtimeRetainedEventSchema.safeParse(cwd).success).toBe(true);
      expect(runtimeAssetsSchema.safeParse({ ...assets, node_path: '/usr/bin/node' }).success).toBe(
        false,
      );
    });
    withRuntimeHostPlatform('linux', () => {
      expect(runtimeAssetsSchema.safeParse(assets).success).toBe(false);
      expect(runtimeLifecycleSchema.safeParse(lifecycle).success).toBe(false);
      expect(runtimeRetainedEventSchema.safeParse(cwd).success).toBe(false);
      expect(runtimeAssetsSchema.safeParse({ ...assets, node_path: '/usr/bin/node' }).success).toBe(
        true,
      );
    });
  });

  it('reads the real platform at parse time and restores it after an override', () => {
    const native = process.platform === 'win32' ? 'C:\\repo' : '/repo';
    const foreign = process.platform === 'win32' ? '/repo' : 'C:\\repo';
    expect(runtimeHostPathSchema.safeParse(native).success).toBe(true);
    expect(runtimeHostPathSchema.safeParse(foreign).success).toBe(false);
    expect(() =>
      withRuntimeHostPlatform(process.platform === 'win32' ? 'linux' : 'win32', () => {
        expect(runtimeHostPathSchema.safeParse(foreign).success).toBe(true);
        throw new Error('inside');
      }),
    ).toThrow('inside');
    expect(runtimeHostPathSchema.safeParse(foreign).success).toBe(false);
    expect(runtimeHostPathSchema.safeParse(native).success).toBe(true);
  });
});

describe('runtime supervisor record', () => {
  const identity = {
    runtime_id: randomUUID(),
    incarnation: randomUUID(),
    launch_id: randomUUID(),
    profile_id: 'a'.repeat(10),
    project_id: 'b'.repeat(10),
    session_id: randomUUID(),
    canonical_worktree_path: 'C:\\repo',
  };
  const record = (kind: string, name = `puddler-0123abcd-${identity.runtime_id}.process`) => ({
    format: 1,
    identity,
    kind,
    name,
    domain: null,
    node_path: 'C:\\puddle\\bin\\versions\\1~0\\bin\\node.exe',
    entry_path: 'C:\\puddle\\bin\\versions\\1~0\\daemon\\puddler.mjs',
    state: 'dispatching',
  });
  const parses = (value: unknown) =>
    withRuntimeHostPlatform('win32', () => runtimeSupervisorSchema.safeParse(value).success);

  it('records an owner the Windows supervisor parents under kind windows', () => {
    expect(parses(record('windows'))).toBe(true);
    expect(parses(record('detached'))).toBe(true);
    // The name rule is unchanged: a windows owner is a `.process`, never a unit or a label.
    expect(parses(record('windows', `puddler-0123abcd-${identity.runtime_id}.task`))).toBe(false);
    expect(parses(record('scheduled-task'))).toBe(false);
  });
});
