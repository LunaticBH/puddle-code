import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Account } from '@puddle/shared';
import { loginOutcome } from '../../src/agents/accounts/login-outcome.js';
import { geminiSignedIn } from '../../src/agents/gemini-cli/login.js';
import { geminiCli } from '../../src/agents/gemini-cli/index.js';

/**
 * Gemini CLI 0.73.0's sign-in, read in its bundle (K22). Google writes
 * `google_accounts.json` before its browser step and `oauth_creds.json` even
 * when it then refuses the client, and the auth picker records `selectedType`
 * in settings as soon as a method is chosen. None of those says the account
 * can work. So the files are a presence-only check, and only Gemini's own
 * screen, its composer with no auth error, confirms a sign-in.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try {
      chmodSync(join(dir, '.gemini', 'oauth_creds.json'), 0o600);
    } catch {
      /* not every case writes it */
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

function configDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'gm-login-'));
  dirs.push(dir);
  mkdirSync(join(dir, '.gemini'));
  return dir;
}

function account(config_dir: string): Account {
  return {
    id: 7,
    profile_id: 'p',
    agent_type: 'gemini-cli',
    label: 'work',
    config_dir,
    logged_in: false,
    skip_permissions_default: false,
    created_at: new Date().toISOString(),
  } as Account;
}

// Strings from the 0.73.0 bundle (interactiveCli-4RVOVUZV.js, chunk-ZNXJHYID.js
// and chunk-O37JZ627.js), and the refusal the owner saw on 2026-12-12.
const COMPOSER = ' >   Type your message or @path/to/file';
const REFUSAL =
  'This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products';
const PICKER = [
  'Get started',
  'How would you like to authenticate for this project?',
  '(●) Sign in with Google',
  '( ) Use Gemini API Key',
  '( ) Vertex AI',
].join('\n');

describe('gemini-cli sign-in check (K22)', () => {
  it('is a presence-only check', () => {
    expect(geminiCli.loginCheck).toBe('presence');
  });

  it('counts neither google_accounts.json nor a chosen auth type alone', async () => {
    const cfg = configDir();
    writeFileSync(join(cfg, '.gemini', 'google_accounts.json'), '{"active":"x"}');
    writeFileSync(
      join(cfg, '.gemini', 'settings.json'),
      JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } } }),
    );
    expect(await geminiCli.checkLoggedIn?.(account(cfg))).toBe(false);
    writeFileSync(
      join(cfg, '.gemini', 'settings.json'),
      JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } } }),
    );
    expect(await geminiCli.checkLoggedIn?.(account(cfg))).toBe(false);
  });

  it.each([
    ['a Google sign-in', ['.gemini', 'oauth_creds.json']],
    ['an API key in the account file', ['.gemini', 'gemini-credentials.json']],
    ['a key file in the account', ['.gemini', '.env']],
    ['a key file at the account home', ['.env']],
  ])('counts %s by its presence', async (_name, parts) => {
    const cfg = configDir();
    writeFileSync(join(cfg, ...parts), 'not json at all');
    expect(await geminiCli.checkLoggedIn?.(account(cfg))).toBe(true);
  });

  // On POSIX the file cannot be read at all, so only its presence can count.
  // Windows has no owner mode bit that stops a read: there the case still pins
  // presence, without proving that nothing was read.
  it('never reads a credential file', async () => {
    const cfg = configDir();
    const creds = join(cfg, '.gemini', 'oauth_creds.json');
    writeFileSync(creds, '{}');
    chmodSync(creds, 0o000);
    expect(await geminiCli.checkLoggedIn?.(account(cfg))).toBe(true);
  });

  // Vertex AI keeps nothing in the account: Gemini needs a project and a
  // location (or an express key) in its environment, as validateAuthMethod reads.
  it('counts Vertex AI only with the project and location Gemini requires', async () => {
    const cfg = configDir();
    writeFileSync(
      join(cfg, '.gemini', 'settings.json'),
      JSON.stringify({ security: { auth: { selectedType: 'vertex-ai' } } }),
    );
    expect(await geminiSignedIn(cfg, {})).toBe(false);
    expect(await geminiSignedIn(cfg, { GOOGLE_CLOUD_PROJECT: 'p' })).toBe(false);
    expect(
      await geminiSignedIn(cfg, { GOOGLE_CLOUD_PROJECT: 'p', GOOGLE_CLOUD_LOCATION: 'l' }),
    ).toBe(true);
    expect(
      await geminiSignedIn(cfg, { GOOGLE_CLOUD_PROJECT_ID: 'p', GOOGLE_CLOUD_LOCATION: 'l' }),
    ).toBe(true);
    // Another method with the same variables is still not signed in.
    writeFileSync(
      join(cfg, '.gemini', 'settings.json'),
      JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } } }),
    );
    expect(
      await geminiSignedIn(cfg, { GOOGLE_CLOUD_PROJECT: 'p', GOOGLE_CLOUD_LOCATION: 'l' }),
    ).toBe(false);
  });

  it('watches the credential files only, inside the account', () => {
    const paths = geminiCli.loginEvidence?.({ config_dir: '/cfg' }) ?? [];
    expect(paths).toEqual([
      join('/cfg', '.gemini', 'oauth_creds.json'),
      join('/cfg', '.gemini', 'gemini-credentials.json'),
      join('/cfg', '.gemini', '.env'),
      join('/cfg', '.env'),
      join('/cfg', '.gemini', 'settings.json'),
    ]);
  });
});

describe('gemini-cli login screen (K22)', () => {
  const screen = (text: string) => geminiCli.loginScreen?.(text);

  it('says signed in only when the composer shows', () => {
    expect(screen(COMPOSER)).toBe('signed_in');
    expect(screen(PICKER)).toBe('pending');
    expect(screen(' Waiting for authentication... (Press Esc or Ctrl+C to cancel)')).toBe(
      'pending',
    );
    expect(screen('Authentication succeeded')).toBe('pending');
    expect(
      screen(
        "You've successfully signed in with Google. Gemini CLI needs to be restarted.\nPress R to restart, or Esc to choose a different authentication method.",
      ),
    ).toBe('pending');
    expect(screen('Do you trust the files in this folder?')).toBe('pending');
    expect(screen('')).toBe('pending');
  });

  it.each([
    ['the client refusal', REFUSAL],
    [
      'a failed sign-in',
      'Failed to sign in. Message: Request had invalid authentication credentials.',
    ],
    ['a failed authentication', 'Failed to authenticate: request to oauth2 failed'],
    ['an OAuth error', 'Google OAuth error: access_denied. The user denied access.'],
    [
      'a missing project',
      'This account requires setting the GOOGLE_CLOUD_PROJECT or GOOGLE_CLOUD_PROJECT_ID env var.',
    ],
    [
      'a missing API key',
      'When using Gemini API, you must specify the GEMINI_API_KEY environment variable.',
    ],
    ['a missing Vertex setup', 'When using Vertex AI, you must specify either:'],
    ['a cancelled sign-in', 'Authentication cancelled.'],
    ['a timed-out sign-in', 'Authentication timed out. Please try again.'],
  ])('says refused on %s, even with the composer drawn', (_name, text) => {
    expect(screen(text)).toBe('refused');
    expect(screen(`${text}\n${COMPOSER}`)).toBe('refused');
  });

  // A start-up banner may name Antigravity on every launch, and an MCP server's
  // own sign-in can fail: neither is the account's sign-in.
  it('is not refused by a banner naming Antigravity or by an MCP server', () => {
    expect(screen(`Gemini CLI is moving: try the Antigravity CLI.\n${COMPOSER}`)).toBe('signed_in');
    expect(
      screen(`Failed to authenticate with MCP server 'docs': token expired\n${COMPOSER}`),
    ).toBe('signed_in');
  });
});

describe('gemini-cli presence sign-in through the login outcome (K22)', () => {
  it('is refused on the refusal screen although Google wrote its files', async () => {
    const cfg = configDir();
    writeFileSync(join(cfg, '.gemini', 'google_accounts.json'), '{}');
    writeFileSync(join(cfg, '.gemini', 'oauth_creds.json'), '{}');
    const verdict = geminiCli.loginScreen?.(`${REFUSAL}\n${COMPOSER}`);
    expect(await loginOutcome(geminiCli, account(cfg), { phase: 'watch', verdict })).toEqual({
      write: false,
      state: 'refused',
    });
    expect(
      await loginOutcome(geminiCli, account(cfg), { phase: 'ending', exitCode: 0, verdict }),
    ).toEqual({ write: false, state: 'refused' });
  });

  it('is accepted on the composer with a stored key, and never from files alone', async () => {
    const cfg = configDir();
    writeFileSync(join(cfg, '.gemini', 'gemini-credentials.json'), 'sealed');
    const verdict = geminiCli.loginScreen?.(COMPOSER);
    expect(await loginOutcome(geminiCli, account(cfg), { phase: 'watch', verdict })).toEqual({
      write: true,
      state: 'signed_in',
    });
    // The picker still showing: the key may be from an earlier attempt.
    expect(
      await loginOutcome(geminiCli, account(cfg), {
        phase: 'watch',
        verdict: geminiCli.loginScreen?.(PICKER),
      }),
    ).toEqual({ write: null, state: null });
    // No login running: presence leaves the flag alone.
    expect(await loginOutcome(geminiCli, account(cfg), { phase: 'boot' })).toEqual({
      write: null,
      state: null,
    });
  });

  it('is not signed in on the composer with only google_accounts.json', async () => {
    const cfg = configDir();
    writeFileSync(join(cfg, '.gemini', 'google_accounts.json'), '{}');
    const verdict = geminiCli.loginScreen?.(COMPOSER);
    expect(await loginOutcome(geminiCli, account(cfg), { phase: 'watch', verdict })).toEqual({
      write: null,
      state: null,
    });
    expect(
      await loginOutcome(geminiCli, account(cfg), { phase: 'ending', exitCode: 0, verdict }),
    ).toEqual({ write: false, state: null });
  });
});

describe('gemini-cli login folder and copy (K22)', () => {
  it('runs the login in a Puddle-owned folder it trusts for the login only', () => {
    expect(geminiCli.loginFolder).toEqual({
      name: 'puddle-login',
      env: { GEMINI_CLI_TRUST_WORKSPACE: 'true' },
    });
    // Sessions keep Gemini's own trust question for the user's project.
    expect(geminiCli.env({ config_dir: '/cfg' })).not.toHaveProperty('GEMINI_CLI_TRUST_WORKSPACE');
    const opts = { worktreePath: '/wt', sessionId: 's', skipPermissions: true, prompt: 'p' };
    expect(geminiCli.launchArgs(opts)).not.toContain('--skip-trust');
    expect(geminiCli.resumeArgs('r', opts)).not.toContain('--skip-trust');
  });

  it('names the sign-ins that still work and where personal sign-in went', () => {
    const hint = geminiCli.loginHint ?? '';
    expect(hint).toMatch(/API key/);
    expect(hint).toMatch(/Code Assist licen[cs]e/);
    expect(hint).toMatch(/Vertex AI/);
    expect(hint).toMatch(/Antigravity/);
    expect(hint).not.toMatch(/Ctrl\+C/);
  });

  // K22 review: GOOGLE_APPLICATION_CREDENTIALS is taken out of the agent, so
  // Vertex AI signs in through the host's gcloud application-default
  // credentials (google-auth-library reads them from HOME or APPDATA, not the
  // account), and a re-login of a signed-in account is never closed for the
  // user, since no check can tell the new sign-in from the old one.
  it('says what Vertex AI needs now and how a re-login ends', () => {
    const hint = geminiCli.loginHint ?? '';
    expect(hint).toMatch(/gcloud application-default credentials/);
    expect(hint).toMatch(/GOOGLE_CLOUD_PROJECT and GOOGLE_CLOUD_LOCATION/);
    expect(hint).not.toMatch(/Vertex AI \(GOOGLE_CLOUD_PROJECT/);
    expect(hint).toMatch(/A first sign-in closes this window by itself\./);
    expect(hint).toMatch(/type \/auth, then type \/quit when you are done/i);
    expect(hint).not.toMatch(/Puddle closes the agent once/);
  });
});
