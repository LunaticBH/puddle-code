import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { mergeAgentEnv } from '../../src/agents/agent-process.js';
import { discoverClaudeRef } from '../../src/agents/claude-code/transcript-files.js';
import { scrubbedEnv } from '../../src/agents/claude-code/usage-cli.js';
import { sameNativeCwd } from '../../src/agents/native-cwd.js';

describe('native cwd identity', () => {
  it('is exact on POSIX', () => {
    expect(sameNativeCwd('/wt', '/wt', 'linux')).toBe(true);
    expect(sameNativeCwd('/WT', '/wt', 'linux')).toBe(false);
    expect(sameNativeCwd('/wt/', '/wt', 'linux')).toBe(false);
  });

  it('ignores case, separators and the verbatim prefix on Windows', () => {
    const wt = 'C:\\Users\\A\\repo';
    for (const recorded of [
      'c:\\users\\a\\repo',
      'C:/Users/A/repo',
      'C:\\Users\\A\\repo\\',
      '\\\\?\\C:\\Users\\A\\repo',
    ]) {
      expect(sameNativeCwd(recorded, wt, 'win32')).toBe(true);
    }
    expect(sameNativeCwd('\\\\?\\UNC\\host\\share\\repo', '\\\\host\\share\\repo', 'win32')).toBe(
      true,
    );
    expect(sameNativeCwd('C:\\Users\\A\\repo-copy', wt, 'win32')).toBe(false);
    expect(sameNativeCwd('D:\\Users\\A\\repo', wt, 'win32')).toBe(false);
  });
});

describe('Claude conversation recovery by recorded cwd', () => {
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  });

  /** A config dir whose one transcript, in a Windows-named project bucket, records `cwd`. */
  function config(cwd: string): string {
    const home = mkdtempSync(join(tmpdir(), 'puddle-claude-cwd-'));
    homes.push(home);
    const bucket = join(home, 'projects', 'C--Users-A-repo');
    mkdirSync(bucket, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(bucket, '12345678-1111-4111-8111-111111111111.jsonl'),
      JSON.stringify({ type: 'user', cwd, message: { content: 'hi' } }) + '\n',
    );
    return home;
  }

  it('matches a Windows spelling of the worktree on Windows only, and names the ref by file', async () => {
    const dir = config('C:\\Users\\A\\repo');
    for (const worktree of ['c:/users/a/repo', 'C:\\Users\\A\\repo\\', '\\\\?\\C:\\Users\\A\\repo'])
      expect(await discoverClaudeRef(dir, worktree, 'win32')).toBe(
        '12345678-1111-4111-8111-111111111111',
      );
    expect(await discoverClaudeRef(dir, 'C:\\Users\\A\\repo-copy', 'win32')).toBeNull();
    expect(await discoverClaudeRef(dir, 'c:/users/a/repo', 'linux')).toBeNull();
    expect(await discoverClaudeRef(dir, 'C:\\Users\\A\\repo', 'linux')).toBe(
      '12345678-1111-4111-8111-111111111111',
    );
  });
});

describe('Windows environment handling', () => {
  it('scrubs credentials and nested-session markers under any spelling', () => {
    const base = {
      Anthropic_Api_Key: 'k',
      anthropic_auth_token: 't',
      ClaudeCode: '1',
      claude_code_entrypoint: 'cli',
      Claude_Config_Dir: '/old',
      Path: 'p',
      NoDefaultCurrentDirectoryInExePath: 'puddle',
    };
    // Claude Code's agent view is set off after the scrub (peer agents X53).
    expect(scrubbedEnv('/cfg', 'win32', base)).toEqual({
      Claude_Config_Dir: '/cfg',
      Path: 'p',
      CLAUDE_CODE_DISABLE_AGENT_VIEW: '1',
    });
    // POSIX names are case-sensitive: only the exact spellings are scrubbed.
    expect(
      scrubbedEnv('/cfg', 'linux', {
        ...base,
        ANTHROPIC_API_KEY: 'k',
        CLAUDECODE: '1',
        CLAUDE_CODE_X: 'y',
      }),
    ).toEqual({ ...base, CLAUDE_CONFIG_DIR: '/cfg', CLAUDE_CODE_DISABLE_AGENT_VIEW: '1' });
  });

  it('merges a runtime agent environment without duplicate Windows keys', () => {
    const captured = { Path: 'captured', HOME: 'h' };
    const adapter = { PATH: 'adapter', CLAUDE_CONFIG_DIR: 'c' };
    const assets = { puddle_agent_helper_dir: 'x', PUDDLE_AGENT_HELPER_DIR: 'pinned' };
    expect(mergeAgentEnv([captured, adapter, assets], 'win32')).toEqual({
      Path: 'adapter',
      HOME: 'h',
      CLAUDE_CONFIG_DIR: 'c',
      puddle_agent_helper_dir: 'pinned',
    });
    // POSIX keeps the plain spread, both spellings included.
    expect(mergeAgentEnv([captured, adapter, assets], 'linux')).toEqual({
      ...captured,
      ...adapter,
      ...assets,
    });
  });
});
