import { describe, expect, it } from 'vitest';
import type { Account } from '@puddle/shared';
import type { LifecycleLaunchContext } from '../../src/agents/adapter.js';
import { geminiDriver } from '../../src/agents/gemini-cli/headless.js';
import { geminiCli } from '../../src/agents/gemini-cli/index.js';

const account = { config_dir: '/cfg' } as Account;

// Read in the Gemini CLI 0.73.0 bundle (chunk-ZNXJHYID.js): HybridTokenStorage
// keeps an API key in the OS keychain, one "gemini-cli-api-key" entry for the
// whole machine, unless GEMINI_FORCE_FILE_STORAGE is "true", when it is an
// encrypted file under GEMINI_CLI_HOME. An inherited GEMINI_API_KEY (or the
// Google credential variables) wins over whatever the account stored, and CI or
// GITHUB_ACTIONS set to "true" make the TUI headless. A variable is removed,
// never set to an empty value. Gemini loads `.env` files only into variables
// that are not already present, so removal is what lets the account's own
// `.env` sign it in, and also what lets a project's `.env`, or one in a folder
// above it, reach every account working there (decision 2 of K22).
describe('gemini-cli account isolation (K22)', () => {
  it('keeps an API key in an encrypted file in the account, never the shared keychain', () => {
    const env = geminiCli.env(account);
    expect(env).toEqual({ GEMINI_CLI_HOME: '/cfg', GEMINI_FORCE_FILE_STORAGE: 'true' });
    expect(env['GEMINI_FORCE_ENCRYPTED_FILE_STORAGE']).toBeUndefined();
    expect(env['GEMINI_CONFIG_DIR']).toBeUndefined();
  });

  it('takes out every inherited variable that would sign in past the account', () => {
    expect([...(geminiCli.unsetEnv ?? [])].sort()).toEqual(
      [
        'CI',
        'GEMINI_API_KEY',
        'GEMINI_CLI_IN_SHELL',
        'GEMINI_CLI_NESTED_SESSION',
        'GEMINI_FORCE_ENCRYPTED_FILE_STORAGE',
        'GITHUB_ACTIONS',
        'GOOGLE_API_KEY',
        'GOOGLE_APPLICATION_CREDENTIALS',
        'GOOGLE_CLOUD_ACCESS_TOKEN',
        'GOOGLE_GENAI_USE_GCA',
        'GOOGLE_GENAI_USE_VERTEXAI',
      ].sort(),
    );
    // The account's own variables are never among them.
    for (const key of Object.keys(geminiCli.env(account)))
      expect(geminiCli.unsetEnv).not.toContain(key);
  });

  it('gives headless turns the same account variables', () => {
    const driver = geminiDriver({
      account,
      opts: { worktreePath: '/wt', sessionId: 's', skipPermissions: false },
    } as unknown as LifecycleLaunchContext);
    expect(driver.env).toEqual(geminiCli.env(account));
  });
});
