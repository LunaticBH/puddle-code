import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';

/**
 * PowerShell's language mode, read once per shell executable. Under
 * ConstrainedLanguage (AppLocker or WDAC) the session hook's method calls
 * (`[ScriptBlock]::Create`, `[IO.File]::ReadAllText`) are refused, so the
 * shell would start without cwd, environment or history isolation. Puddle
 * refuses such a host clearly instead (docs/roadmap/windows-native.md).
 */
export type PowerShellLanguageProbe = (shell: string) => Promise<string>;

const PROBE_TIMEOUT_MS = 20_000;

/** Ask `shell` for its language mode, without the user's profile. */
export const readPowerShellLanguageMode: PowerShellLanguageProbe = (shell) =>
  new Promise((resolve, reject) => {
    execFile(
      shell,
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '$ExecutionContext.SessionState.LanguageMode.ToString()',
      ],
      // Never in a worktree: the probe is Puddle's own spawn, not the user's.
      { cwd: tmpdir(), windowsHide: true, timeout: PROBE_TIMEOUT_MS, encoding: 'utf8' },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout.trim());
      },
    );
  });

/** A PowerShell host Puddle refuses to run sessions in. */
export class PowerShellLanguageError extends Error {
  constructor(
    readonly shell: string,
    readonly mode: string,
  ) {
    super(
      `${shell} runs in ${mode || 'an unknown'} language mode (AppLocker or WDAC policy), ` +
        "which blocks Puddle's session shell hook. Puddle needs PowerShell in FullLanguage mode.",
    );
    this.name = 'PowerShellLanguageError';
  }
}

/**
 * Caches a successful reading per shell path. A probe that could not read the
 * mode (the shell did not start, or timed out) is retried once before the
 * launch is refused: concurrent launches, such as boot auto-resume, share the
 * in-flight probe, so one slow cold start must not refuse them all together.
 * A failure that survives the retry is not cached, so a later launch asks
 * again. A mode that was read and is not FullLanguage is a definite refusal
 * and is never retried.
 */
export class PowerShellLanguageGate {
  private readonly modes = new Map<string, Promise<string>>();

  constructor(private readonly probe: PowerShellLanguageProbe = readPowerShellLanguageMode) {}

  async require(shell: string): Promise<void> {
    let mode = this.modes.get(shell);
    if (!mode) {
      mode = this.probe(shell).catch(() => this.probe(shell));
      this.modes.set(shell, mode);
      mode.catch(() => {
        if (this.modes.get(shell) === mode) this.modes.delete(shell);
      });
    }
    let value: string;
    try {
      value = await mode;
    } catch (error) {
      throw new Error(`could not start ${shell}: ${(error as Error).message}`, { cause: error });
    }
    if (value !== 'FullLanguage') throw new PowerShellLanguageError(shell, value);
  }
}
