/**
 * The CLI and connector workers' profile (see run-guard.ts `prepareProfile`).
 * Their global setup hands each project its own variables through Vitest's
 * `provide`; the setup file applies them here, inside that project's worker,
 * so another project's workers in the same run keep their own environment.
 *
 * This module imports nothing on purpose, like teardowns.ts: the setup file
 * loads it before each test file's vi.mock calls apply.
 */

/** The key the global setup provides the variables under. */
export const PROFILE_KEY = 'puddleTestProfile';

declare module 'vitest' {
  export interface ProvidedContext {
    /** The worker's profile variables; absent off Windows. */
    puddleTestProfile: Record<string, string> | undefined;
  }
}

/**
 * Points `env`'s profile at `variables` and removes the coding-agent
 * variables (CLAUDECODE, CLAUDE_CODE_*), so a test that falls back to
 * `os.homedir()` or `~/.puddle` never reaches the real profile and nothing it
 * starts takes itself for a nested agent session.
 */
export function applyProfile(variables: Record<string, string>, env: NodeJS.ProcessEnv): void {
  Object.assign(env, variables);
  for (const name of Object.keys(env)) {
    if (name === 'CLAUDECODE' || name.startsWith('CLAUDE_CODE_')) delete env[name];
  }
}
