import { stripAnsi } from '../../pty/ansi.js';

/** `auth list`'s closing count lines: `N credentials`, `N environment variable(s)`. */
const COUNT = /(\d+)\s+(?:credentials?|environment\s+variables?)\b/gi;
/** The box drawing and bullets OpenCode's prompts draw around its lines. */
const DRAWING = /[│┃┌┐└┘├┤─━●○◇◆◒◐◓◑|]/g;
/** Section headings, never providers. */
const HEADING = /^(#|Credentials|Providers|Environment)\b/i;

/**
 * Whether `opencode auth list` shows at least one provider (K21 review). The
 * output is OpenCode's own status: Puddle reads its counts in memory and drops
 * it, never logs or stores it, and never opens the credential store itself.
 *
 * With its closing count lines, any count above 0 is a provider: a stored
 * credential, or a provider variable in the environment the daemon passes on.
 * Without them, an output shape not checked against a live CLI here, any line
 * beyond the headings counts, as through 0.5.13. So an unknown shape never
 * reads as signed out on a guess.
 */
export function authListShowsProvider(stdout: string): boolean {
  const text = stripAnsi(stdout);
  const counts = [...text.matchAll(COUNT)].map((match) => Number(match[1]));
  if (counts.length > 0) return counts.some((count) => count > 0);
  return text.split(/\r?\n/).some((line) => {
    const rest = line.replace(DRAWING, '').trim();
    return rest !== '' && !HEADING.test(rest);
  });
}
