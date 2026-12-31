import { expect, it } from 'vitest';
import { isTerminalSubmission } from '../../src/pty/submission.js';

// The chat composer sends one write: its text through xterm's paste encoder,
// then Return (`web/src/features/terminal/input/input.ts`). Upstream's prompt
// time (`last_prompt_at`) must see both of its shapes as a submission.
it('counts both shapes of a chat composer send as a submission', () => {
  expect(isTerminalSubmission('\x1b[200~first line\nsecond line\x1b[201~\r')).toBe(true);
  expect(isTerminalSubmission('one line\r')).toBe(true);
  // A paste without Return, and a line break typed in an editor, are not sends.
  expect(isTerminalSubmission('\x1b[200~text\x1b[201~')).toBe(false);
  expect(isTerminalSubmission('text\n')).toBe(false);
});
