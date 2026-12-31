import { win32 } from 'node:path';
import { system32Path, type Environment } from '@puddle/shared/node/platform';
import { powershellLiteral } from './shell-quote.js';

/**
 * One command string that every shell a Windows agent CLI may pick runs
 * alike: cmd.exe (`/d /s /c`), Windows PowerShell 5.1 (`-Command`) and Git
 * Bash (`bash -c`). Agent CLIs whose hooks or status line have only a shell
 * form (Claude Code's status line, Gemini CLI hooks) use it; Claude Code's
 * hooks use the exec form instead and need no shell at all.
 *
 * Two forms, both run on Windows 11 with Windows PowerShell 5.1.26100 and Git
 * for Windows (2026-12-06, docs/engineering/host/windows-native.md):
 * - plain: every token bare, paths with `/` separators, when each token holds
 *   only characters none of those shells interprets;
 * - encoded: otherwise, System32 Windows PowerShell runs
 *   `& '<program>' '<arg>'…; exit $LASTEXITCODE` from `-EncodedCommand`
 *   (base64 of UTF-16LE), text that all three shells pass through untouched.
 *   It costs a PowerShell start (about 250 ms more per run on that machine).
 *
 * Exit codes survive only as zero versus non-zero: an outer PowerShell
 * `-Command` collapses any failure to 1, whatever the inner `exit` says.
 * Decisions therefore travel through stdout, never through the exit code.
 */
const PLAIN_PATH = /^[A-Za-z]:(?:\/[A-Za-z0-9._~-]+)+$/;
const PLAIN_WORD = /^[A-Za-z0-9._-]+$/;
const ENCODED_FLAGS = '-NoLogo -NoProfile -NonInteractive -EncodedCommand';

function plainToken(token: string): string | null {
  const path = token.replaceAll('\\', '/');
  if (PLAIN_PATH.test(path)) return path;
  return PLAIN_WORD.test(token) ? token : null;
}

export function windowsShellCommand(
  tokens: readonly string[],
  env: Environment = process.env,
): string {
  if (!tokens.length) throw new Error('A hook command needs a program');
  const plain = tokens.map(plainToken);
  if (plain.every((token): token is string => token !== null)) return plain.join(' ');
  const powershell = system32Path(
    win32.join('WindowsPowerShell', 'v1.0', 'powershell.exe'),
    env,
  ).replaceAll('\\', '/');
  const program = PLAIN_PATH.test(powershell) ? powershell : 'powershell.exe';
  const script = `& ${tokens.map(powershellLiteral).join(' ')}; exit $LASTEXITCODE`;
  return `${program} ${ENCODED_FLAGS} ${Buffer.from(script, 'utf16le').toString('base64')}`;
}

/** Splits one PowerShell call `& 'a' 'b'…` (as written above) back into its literals. */
function powershellCall(script: string): string[] | null {
  const body = /^& (.*?)(?:; exit \$LASTEXITCODE)?$/s.exec(script)?.[1];
  if (body === undefined) return null;
  const tokens: string[] = [];
  const literal = /'((?:[^'‘-‛]|['‘-‛]{2})*)'(?: |$)/y;
  while (literal.lastIndex < body.length) {
    const match = literal.exec(body);
    if (!match) return null;
    tokens.push(match[1]!.replace(/(['‘-‛])\1/g, '$1'));
  }
  return tokens.length ? tokens : null;
}

/**
 * The tokens of a command {@link windowsShellCommand} could have written, in
 * either form, or null for anything else. The earlier fork's encoded form,
 * which had no trailing `exit`, is read too. Recognition only: the result is
 * never run.
 */
export function windowsShellTokens(command: string): string[] | null {
  const encoded = new RegExp(`^(\\S+) ${ENCODED_FLAGS} ([A-Za-z0-9+/]+={0,2})$`).exec(command);
  if (encoded) {
    if (win32.basename(encoded[1]!).toLowerCase() !== 'powershell.exe') return null;
    return powershellCall(Buffer.from(encoded[2]!, 'base64').toString('utf16le'));
  }
  const tokens = command.split(' ');
  return tokens.every((token) => plainToken(token) === token) ? tokens : null;
}

/** Whether an encoded-form command runs a token naming `file` (a path ending in it or the name itself). */
export function encodedCommandRuns(command: string, file: string): boolean {
  if (!command.includes(ENCODED_FLAGS)) return false;
  const tokens = windowsShellTokens(command);
  return !!tokens?.some((token) => namesFile(token, file));
}

/** Whether `token` is `file` itself or a path whose last segment is `file`. */
export function namesFile(token: string, file: string): boolean {
  return token === file || token.endsWith(`/${file}`) || token.endsWith(`\\${file}`);
}
