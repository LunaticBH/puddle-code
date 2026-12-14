import { describe, expect, it } from 'vitest';
import { codex } from '../../../src/agents/codex/index.js';
import { CODEX_LOGIN_FOLDER, codexLoginHint } from '../../../src/agents/codex/login.js';

// K25: the Codex login runs in K22's private login folder, and on Windows its
// hint names the sandbox prompt Codex 0.177.4 may show after sign-in.
describe('the Codex login', () => {
  it('runs in an empty folder of its own inside the account, with no extra variables', () => {
    expect(CODEX_LOGIN_FOLDER).toEqual({ name: 'puddle-login' });
    expect(codex.loginFolder).toBe(CODEX_LOGIN_FOLDER);
  });

  it('keeps the K21 sign-in guidance on every platform', () => {
    for (const platform of ['linux', 'darwin', 'win32'] as const) {
      const hint = codexLoginHint(platform);
      expect(hint).toMatch(/^Pick a sign-in method on Codex’s own screen\./);
      expect(hint).toMatch(/A first sign-in closes this window by itself\./);
      expect(hint).toMatch(/Ctrl\+C twice/);
      expect(hint).not.toMatch(/—|;/);
    }
  });

  it('names the Windows sandbox prompt on Windows only, and never answers it', () => {
    const windows = codexLoginHint('win32');
    expect(windows).toMatch(/may ask to set up its sandbox after you sign in/);
    expect(windows).toMatch(/needs Administrator/);
    expect(windows).toMatch(/Windows permission prompt/);
    expect(windows).toMatch(/Quit finishes the sign-in/);
    for (const platform of ['linux', 'darwin'] as const)
      expect(codexLoginHint(platform)).not.toMatch(/sandbox|Administrator/);
    expect(codex.loginHint).toBe(codexLoginHint(process.platform));
    expect(codex.loginArgs()).toEqual([]);
  });
});
