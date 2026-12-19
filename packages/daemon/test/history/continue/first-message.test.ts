import { describe, expect, it } from 'vitest';
import { quoteCmdArgument } from '@puddle/shared/node/platform';
import { CONTINUE_FIRST_MESSAGE } from '../../../src/history/continue/first-message.js';

describe('continue first message', () => {
  it('is short printable ASCII that every command line passes as one argument', () => {
    expect(CONTINUE_FIRST_MESSAGE.length).toBeLessThan(300);
    expect(CONTINUE_FIRST_MESSAGE).toMatch(/^[\x20-\x7e]+$/);
    for (const char of ['"', '%', '!']) expect(CONTINUE_FIRST_MESSAGE).not.toContain(char);
    expect(() => quoteCmdArgument(CONTINUE_FIRST_MESSAGE)).not.toThrow();
  });
});
