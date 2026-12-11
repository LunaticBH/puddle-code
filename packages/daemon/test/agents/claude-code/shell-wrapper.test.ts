import { describe, expect, it } from 'vitest';
import { isClaudeShellWrapper } from '../../../src/agents/claude-code/shell-wrapper.js';

/**
 * Claude Code runs each Bash call as a shell that first sources its snapshot
 * of the owner's shell, then evaluates the command (K15). The migration
 * dialog listed that wrapper, its forks and the real command as three rows.
 * Every line below is invented in that shape.
 */
describe('Claude Code shell wrapper rows (K15)', () => {
  const script =
    "source /home/dev/.claude/shell-snapshots/snapshot-bash-1765432100-ab12cd.sh && eval 'node -e setTimeout(()=>{},40000)' \\< /dev/null && pwd -P >| /tmp/claude-ab12-cwd";

  it('recognises the wrapper as ps prints it, with -c and -l in any form', () => {
    expect(isClaudeShellWrapper(`/bin/bash -c -l ${script}`)).toBe(true);
    expect(isClaudeShellWrapper(`bash -l -c ${script}`)).toBe(true);
    expect(isClaudeShellWrapper(`/usr/bin/bash -lc ${script}`)).toBe(true);
    expect(
      isClaudeShellWrapper(`/bin/zsh -c ${script.replace('snapshot-bash', 'snapshot-zsh')}`),
    ).toBe(true);
    expect(isClaudeShellWrapper(`sh -c ${script}`)).toBe(true);
  });

  it('recognises the wrapper as Windows records it, quoted and with backslashes', () => {
    expect(
      isClaudeShellWrapper(
        '"C:\\Program Files\\Git\\bin\\bash.exe" -c -l "source C:\\Users\\dev\\.claude\\shell-snapshots\\snapshot-bash-1765-ab.sh && eval \'npm test\'"',
      ),
    ).toBe(true);
    expect(
      isClaudeShellWrapper(
        'C:\\Git\\usr\\bin\\BASH.EXE -c "source \\"C:\\Users\\A Dev\\.claude\\shell-snapshots\\snapshot-bash-1-x.sh\\" && eval \'ls\'"',
      ),
    ).toBe(true);
  });

  it('leaves every other command alone', () => {
    for (const command of [
      'node -e setTimeout(()=>{},40000)',
      `node ${script}`,
      '/bin/bash -c npm run dev',
      '/bin/bash -c source ~/.bashrc && npm run dev',
      '/bin/bash /home/dev/.claude/shell-snapshots/snapshot-bash-1-x.sh',
      '/bin/bash -c source /home/dev/shell-snapshots-old/snapshot-bash-1-x.sh && ls',
      '/bin/bash -c echo source /home/dev/.claude/shell-snapshots/snapshot-bash-1-x.sh',
      '-bash',
      '',
    ])
      expect(isClaudeShellWrapper(command), command).toBe(false);
  });
});
