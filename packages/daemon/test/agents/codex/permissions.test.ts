import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { pathListDelimiter } from '@puddle/shared/node/platform';
import { codex } from '../../../src/agents/codex/index.js';
import { assertFakeExecutable, writeFakeExecutable } from '../../helpers/fake-executable.js';
import {
  CODEX_REMOTE_PERMISSIONS,
  codexDowngradeRefusal,
  codexPromptsRestoreRefusal,
  expectedThreadPermissions,
  threadPermissionRefusal,
  withThreadPermissions,
  withoutRemotePermissionArgs,
} from '../../../src/agents/codex/permissions.js';

const REF = '019a2c4e-5f60-7a81-92b3-c4d5e6f70812';
const BYPASS = '--dangerously-bypass-approvals-and-sandbox';

// Codex 0.177.4 tui/src/app/startup.rs refuses a remote resume or fork that
// carries any of these (config_persistence.rs has_explicit_resume_permission_override).
describe('remote Codex arguments (K25)', () => {
  it('starts refusing at 0.154.0, the first tag whose remote resume strips permissions', () => {
    expect(CODEX_REMOTE_PERMISSIONS).toEqual([0, 154, 0]);
  });

  it('drops the bypass flag from resume, fork and launch, keeping the positionals', () => {
    expect(withoutRemotePermissionArgs(['resume', BYPASS, REF, 'carry on'])).toEqual([
      'resume',
      REF,
      'carry on',
    ]);
    expect(withoutRemotePermissionArgs(['fork', BYPASS, REF])).toEqual(['fork', REF]);
    expect(withoutRemotePermissionArgs([BYPASS, 'first prompt'])).toEqual(['first prompt']);
  });

  it('leaves skip-off arguments as they are', () => {
    expect(withoutRemotePermissionArgs(['resume', REF, 'carry on'])).toEqual([
      'resume',
      REF,
      'carry on',
    ]);
    expect(withoutRemotePermissionArgs([])).toEqual([]);
  });

  it('drops every override the refusal counts, in each form clap accepts', () => {
    expect(
      withoutRemotePermissionArgs([
        'resume',
        '--yolo',
        '--approve-for-me',
        '--not-so-yolo',
        '--sandbox',
        'workspace-write',
        '--sandbox=read-only',
        '-s',
        'danger-full-access',
        '-sread-only',
        '--ask-for-approval',
        'never',
        '--ask-for-approval=on-request',
        '-a',
        'never',
        '-anever',
        '--add-dir',
        '/elsewhere',
        '--add-dir=/other',
        '-c',
        'approval_policy="never"',
        '-c',
        'approvals_reviewer="auto_review"',
        '-c',
        'sandbox_mode = "danger-full-access"',
        '-c',
        'sandbox_workspace_write.network_access=true',
        '-c',
        'default_permissions="full"',
        '--config',
        'permissions.full.network=true',
        '--config=network.enabled=true',
        '-c"approval_policy"="never"',
        REF,
      ]),
    ).toEqual(['resume', REF]);
  });

  it('keeps options that are not permission overrides, values that only look like them, and what follows --', () => {
    const args = [
      '--remote',
      'ws://127.0.0.1:1',
      '-C',
      '/work',
      '-c',
      'thread_unload_delay_secs=0',
      '-m',
      'gpt-test',
      '--config',
      'model="--yolo"',
      '-c',
      'network_proxy_note="sandbox_mode"',
      'resume',
      REF,
      '--',
      '--sandbox',
      'read-only',
    ];
    expect(withoutRemotePermissionArgs(args)).toEqual(args);
  });
});

describe('thread permissions through the app-server request (K25)', () => {
  it('sets Full Access with approvals never on start, resume and fork for a skip session', () => {
    for (const method of ['thread/start', 'thread/resume', 'thread/fork']) {
      const rewritten = withThreadPermissions(
        {
          id: 7,
          method,
          params: {
            threadId: REF,
            cwd: '/work',
            approvalPolicy: 'on-request',
            sandbox: 'workspace-write',
            permissions: 'workspace',
          },
        },
        true,
      );
      expect(rewritten).toEqual({
        id: 7,
        method,
        params: {
          threadId: REF,
          cwd: '/work',
          approvalPolicy: 'never',
          sandbox: 'danger-full-access',
        },
      });
    }
  });

  it('adds the settings to a request that named none', () => {
    expect(withThreadPermissions({ id: 'a', method: 'thread/resume' }, true)).toEqual({
      id: 'a',
      method: 'thread/resume',
      params: { approvalPolicy: 'never', sandbox: 'danger-full-access' },
    });
  });

  it('never rewrites a skip-off request, a notification, another method or a prediction fork', () => {
    const resume = { id: 1, method: 'thread/resume', params: { threadId: REF } };
    expect(withThreadPermissions(resume, false)).toBeNull();
    expect(withThreadPermissions({ method: 'thread/resume', params: {} }, true)).toBeNull();
    expect(withThreadPermissions({ id: 2, method: 'turn/start', params: {} }, true)).toBeNull();
    // thread_processor.rs refuses any config override on a prediction fork.
    expect(
      withThreadPermissions(
        { id: 3, method: 'thread/fork', params: { threadId: REF, experimentalPredictionMode: {} } },
        true,
      ),
    ).toBeNull();
  });

  it('checks every thread a skip session opens, and resumed or forked threads otherwise', () => {
    expect(expectedThreadPermissions({ id: 1, method: 'thread/start' }, true)).toBe('full-access');
    expect(expectedThreadPermissions({ id: 1, method: 'thread/resume' }, true)).toBe('full-access');
    expect(expectedThreadPermissions({ id: 1, method: 'thread/fork' }, true)).toBe('full-access');
    expect(expectedThreadPermissions({ id: 1, method: 'thread/start' }, false)).toBeNull();
    expect(expectedThreadPermissions({ id: 1, method: 'thread/resume' }, false)).toBe('prompts');
    expect(expectedThreadPermissions({ id: 1, method: 'thread/fork' }, false)).toBe('prompts');
    expect(expectedThreadPermissions({ id: 1, method: 'turn/start' }, true)).toBeNull();
    expect(expectedThreadPermissions({ method: 'thread/resume' }, true)).toBeNull();
    expect(
      expectedThreadPermissions(
        { id: 1, method: 'thread/fork', params: { experimentalPredictionMode: {} } },
        true,
      ),
    ).toBeNull();
  });
});

describe('the confirmed thread permissions (K25)', () => {
  const response = (approvalPolicy: unknown, sandbox: unknown) => ({
    id: 1,
    result: { thread: { id: REF }, approvalPolicy, sandbox },
  });

  it('accepts Full Access with approvals never, or an external sandbox, for a skip session', () => {
    expect(
      threadPermissionRefusal(response('never', { type: 'dangerFullAccess' }), 'full-access'),
    ).toBeNull();
    expect(
      threadPermissionRefusal(
        response('never', { type: 'externalSandbox', networkAccess: 'enabled' }),
        'full-access',
      ),
    ).toBeNull();
  });

  it('refuses a skip session whose thread kept prompts or a sandbox', () => {
    for (const confirmed of [
      response('on-request', { type: 'dangerFullAccess' }),
      response('never', { type: 'workspaceWrite', writableRoots: [] }),
      response(undefined, undefined),
    ]) {
      expect(threadPermissionRefusal(confirmed, 'full-access')).toMatch(
        /did not confirm Full Access with approvals never/,
      );
    }
  });

  it('refuses a skip-off session whose thread would run without prompts', () => {
    for (const confirmed of [
      response('never', { type: 'workspaceWrite', writableRoots: [] }),
      response('on-request', { type: 'dangerFullAccess' }),
      response('untrusted', { type: 'externalSandbox' }),
    ]) {
      const refusal = threadPermissionRefusal(confirmed, 'prompts');
      expect(refusal).toMatch(/this session has skip-permissions off/);
      expect(refusal).not.toMatch(/—|;/);
    }
  });

  // K25 review: a session's skip-permissions is fixed when it is created, so
  // widening the gate or the account opt-in can never make this resume open.
  it('gives the skip-off refusal only advice that can work', () => {
    const refusal = threadPermissionRefusal(
      response('never', { type: 'dangerFullAccess' }),
      'prompts',
    )!;
    expect(refusal).not.toMatch(/allow skip-permissions|opt-in|profile/i);
    expect(refusal).toMatch(/cannot open it with the prompts back on/);
    expect(refusal).toMatch(/\/resume inside a session that has skip-permissions on/);
    expect(refusal).toMatch(/directly in Codex/);
  });

  it('accepts prompt settings for a skip-off session, and ignores an error reply', () => {
    expect(
      threadPermissionRefusal(response('on-request', { type: 'workspaceWrite' }), 'prompts'),
    ).toBeNull();
    expect(
      threadPermissionRefusal(
        response('untrusted', { type: 'readOnly', networkAccess: false }),
        'prompts',
      ),
    ).toBeNull();
    expect(
      threadPermissionRefusal(
        response({ granular: { rules: true } }, { type: 'workspaceWrite' }),
        'prompts',
      ),
    ).toBeNull();
    expect(threadPermissionRefusal({ id: 1, error: { message: 'no' } }, 'full-access')).toBeNull();
  });
});

describe('a resume that would turn skip-permissions off (K25)', () => {
  it('is refused from 0.154.0, where Codex restores the permissions the thread saved', () => {
    for (const version of [
      [0, 154, 0],
      [0, 177, 4],
      [1, 0, 0],
    ] as const) {
      const refusal = codexDowngradeRefusal(version);
      expect(refusal).toMatch(/permissions it saved/);
      expect(refusal).toMatch(/Allow skip-permissions/);
      expect(refusal).not.toMatch(/—|;/);
    }
  });

  it('is allowed before 0.154.0, where Codex resumes with the account settings', () => {
    expect(codexDowngradeRefusal([0, 153, 4])).toBeNull();
    expect(codexDowngradeRefusal([0, 147, 0])).toBeNull();
  });

  it('is refused when the version cannot be read', () => {
    expect(codexDowngradeRefusal(null)).toMatch(/could not read the Codex version/);
  });
});

describe('the Codex adapter’s downgrade check (K25)', () => {
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  });

  /** A fake `codex` that only prints `version`, on a PATH of its own plus Node. */
  function fakeCodex(version: string): Record<string, string> {
    const home = mkdtempSync(join(tmpdir(), 'puddle-codex-version-'));
    homes.push(home);
    writeFakeExecutable(
      home,
      'codex',
      `console.log('codex-cli ' + ${JSON.stringify(version)}); process.exit(0);`,
    );
    const path =
      process.platform === 'win32'
        ? [home, dirname(process.execPath)].join(pathListDelimiter())
        : [home, dirname(process.execPath), '/usr/bin', '/bin'].join(pathListDelimiter());
    if (process.platform === 'win32') assertFakeExecutable('codex', path, home);
    return { PATH: path };
  }

  it('reads the installed version and refuses from 0.154.0', async () => {
    const account = { config_dir: mkdtempSync(join(tmpdir(), 'puddle-codex-account-')) };
    homes.push(account.config_dir);
    expect(await codexPromptsRestoreRefusal(account, fakeCodex('0.177.4'))).toMatch(
      /permissions it saved/,
    );
    expect(await codexPromptsRestoreRefusal(account, fakeCodex('0.153.4'))).toBeNull();
    expect(typeof codex.promptsRestoreRefusal).toBe('function');
  });
});
