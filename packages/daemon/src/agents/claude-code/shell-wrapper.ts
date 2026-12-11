/**
 * Whether a process is the shell Claude Code wraps each Bash call in (K15).
 * Claude Code runs a call as `bash -c -l "source <config>/shell-snapshots/
 * snapshot-bash-<id>.sh && eval '<command>' ..."`, and bash may fork itself
 * once more before the command runs, so the migration dialog listed the
 * wrapper, its fork and the command as several rows. The run that found
 * this (Claude Code 2.1.303 on Windows, 2026-12-11) showed only the start of
 * each row, `bash -c "source .../shell-snapshots/snapshot-bash-...`, cut by
 * the dialog. The rest of the command line, the `ps` form and Git Bash's
 * quoted path are assumed from how each host records a command line.
 *
 * True only for a bash, zsh or sh whose options include `-c` and whose script
 * starts by sourcing a file under a `shell-snapshots` directory named
 * `snapshot-*.sh`. Anything else is an ordinary process.
 */
export function isClaudeShellWrapper(command: string): boolean {
  const head = /^\s*(?:"([^"]+)"|(\S+))\s+(.*)$/s.exec(command);
  if (!head) return false;
  const executable = (head[1] ?? head[2])!;
  const name = (executable.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.exe$/, '');
  if (name !== 'bash' && name !== 'zsh' && name !== 'sh') return false;
  let rest = head[3]!;
  let script = false;
  for (;;) {
    const option = /^(-[a-z]+)\s+(.*)$/is.exec(rest);
    if (!option) break;
    if (option[1]!.includes('c')) script = true;
    rest = option[2]!;
  }
  if (!script) return false;
  // The script, possibly quoted whole, then the snapshot path, possibly quoted
  // itself (escaped inside a quoted script on Windows).
  const source = /^["']?source\s+(?:\\?"((?:[^"\\]|\\(?!"))*)\\?"|'([^']*)'|(\S+))/.exec(rest);
  if (!source) return false;
  const path = source[1] ?? source[2] ?? source[3]!;
  return /(?:^|[\\/])shell-snapshots[\\/]snapshot-[^\\/]*\.sh$/i.test(path);
}
