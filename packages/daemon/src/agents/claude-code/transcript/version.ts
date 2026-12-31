/**
 * The Claude Code version whose CLI transcripts the projection was checked
 * against (roadmap chat-mode fact R1). Null until R1 runs on a real CLI
 * session: the projection is built against the structure-only survey of files
 * the desktop app wrote at 2.1.284 to 2.1.330
 * (`docs/history/reports/2026-12-06-claude-transcript-format.md`), and no record from
 * the 2.1.303 CLI has been seen. Set it only with the version actually
 * checked, and record the date beside it.
 */
export const CLAUDE_TRANSCRIPT_CHECKED: string | null = null;

const parse = (version: string): number[] | null => {
  const match = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:[-+].*)?$/.exec(version);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
};

/**
 * True when records of `version` were not covered by the check: there is no
 * checked version, the version cannot be read, or it is newer than the one
 * checked. Older versions count as covered.
 */
export function isUncheckedClaudeVersion(version: string, checked: string | null): boolean {
  if (checked === null) return true;
  const seen = parse(version);
  const pin = parse(checked);
  if (!seen || !pin) return true;
  for (let index = 0; index < 3; index += 1) {
    if (seen[index]! !== pin[index]!) return seen[index]! > pin[index]!;
  }
  return false;
}
