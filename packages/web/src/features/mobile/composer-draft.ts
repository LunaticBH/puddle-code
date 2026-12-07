import { browserScope } from '../../lib/transport/browser-transport';

/**
 * The phone composer's draft: kept per placement and terminal in session
 * storage, and cleared only after the terminal took the text. Draft storage
 * never holds submitted history.
 */

const sessionStore = () => sessionStorage;

export function composerDraftKey(session: string, term: string): string {
  return browserScope(`puddle.phone.draft:${session}:${term}`);
}

export function loadComposerDraft(key: string, storage: () => Storage = sessionStore): string {
  try {
    return storage().getItem(key) ?? '';
  } catch {
    return '';
  }
}

export function storeComposerDraft(
  key: string,
  text: string,
  storage: () => Storage = sessionStore,
): void {
  try {
    if (text) storage().setItem(key, text);
    else storage().removeItem(key);
  } catch {
    /* The live textarea still retains the draft. */
  }
}

/**
 * Sends and clears the draft only when the send resolved. A refusal (the
 * terminal is not ready) or a failed delivery keeps it and returns the reason.
 */
export async function sendComposerDraft(
  send: () => Promise<void>,
  clear: () => void,
): Promise<string | null> {
  try {
    await send();
  } catch (error) {
    return error instanceof Error
      ? error.message
      : 'Delivery is uncertain. Check the terminal before resending.';
  }
  clear();
  return null;
}
