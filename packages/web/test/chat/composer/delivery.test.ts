import { describe, expect, it, vi } from 'vitest';
import { DELIVERY_UNCERTAIN, deliveryFailure } from '../../../src/features/chat/composer/delivery';
import {
  PASTE_NOT_BRACKETED,
  TERMINAL_NOT_ATTACHED,
  TERMINAL_NOT_READY,
} from '../../../src/features/terminal/input/input';

vi.mock('../../../src/lib/transport/ws', () => ({
  wsManager: { isConnected: () => true, inputReady: () => true, write: () => true },
}));

/**
 * A failed chat write (chat-mode C16b review). Only Puddle's own refusals
 * prove nothing was sent. Anything else may have reached the host.
 */
describe('a failed chat write', () => {
  it.each([TERMINAL_NOT_READY, TERMINAL_NOT_ATTACHED, PASTE_NOT_BRACKETED])(
    'puts the text back after a refusal (%s)',
    (refusal) => {
      expect(deliveryFailure(new Error(refusal))).toEqual({ nothingSent: true, text: refusal });
    },
  );

  it('keeps the bubble and never quotes any other error', () => {
    for (const error of [new Error('Invalid remote response'), new Error(''), 'lost', null]) {
      expect(deliveryFailure(error)).toEqual({ nothingSent: false, text: DELIVERY_UNCERTAIN });
    }
  });
});
