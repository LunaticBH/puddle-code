/**
 * Where the Codex login terminal runs (K22's `loginFolder`, K25): an empty
 * private folder inside the account, so a folder-trust choice Codex records
 * during sign-in (its `[projects."<dir>"]` entry in config.toml) names that
 * folder, never Puddle's home. Codex needs no variable to trust it.
 */
export const CODEX_LOGIN_FOLDER = { name: 'puddle-login' } as const;

const SIGN_IN =
  'Pick a sign-in method on Codex’s own screen. A first sign-in closes this window by itself. ' +
  'Otherwise press Ctrl+C twice to close the agent and finish.';

/**
 * Codex 0.177.4 on Windows shows its sandbox setup prompt at startup when a
 * folder-trust decision was made in that same startup (tui/src/lib.rs at
 * rust-v0.177.4: `should_prompt_windows_sandbox_nux_at_startup =
 * trust_decision_was_made`, compiled for Windows only, false elsewhere). Seen
 * on 2026-12-13 right after a ChatGPT sign-in, with three choices: "Set up
 * default sandbox (requires Administrator permissions)", "Use non-admin
 * sandbox (higher risk if prompt injected)" and "Quit". Quit ended the login
 * and the account read as signed in. Puddle never answers the prompt and never
 * runs `codex sandbox setup`: the choice, and the Windows permission prompt the
 * default option raises on the host, stay the user's (an overrulable decision).
 */
const WINDOWS_SANDBOX =
  ' On Windows, Codex may ask to set up its sandbox after you sign in. Its default option needs ' +
  'Administrator and shows a Windows permission prompt on the host. Quit finishes the sign-in.';

/** The login dialogue's guidance on `platform`: the sandbox sentence on Windows only. */
export function codexLoginHint(platform: NodeJS.Platform): string {
  return platform === 'win32' ? SIGN_IN + WINDOWS_SANDBOX : SIGN_IN;
}
