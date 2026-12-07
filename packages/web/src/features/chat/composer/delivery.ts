import { isTerminalRefusal } from '../../terminal/input/input';

/** The fixed wording for a write that may or may not have reached Claude. */
export const DELIVERY_UNCERTAIN = 'Delivery is uncertain. Check the terminal before sending again.';

/**
 * What a failed chat write means (chat-mode C16b review). Only Puddle's own
 * refusals, thrown before anything left the browser, prove that nothing was
 * sent: then the text goes back to the field with that refusal's fixed
 * wording. Any other failure, such as a lost remote reply, may already have
 * reached the host, so the pending bubble stays (it can still match, or turn
 * overdue) and the owner is told to check the terminal. An error's own
 * message is never shown.
 */
export function deliveryFailure(error: unknown): { nothingSent: boolean; text: string } {
  if (isTerminalRefusal(error)) return { nothingSent: true, text: error.message };
  return { nothingSent: false, text: DELIVERY_UNCERTAIN };
}
