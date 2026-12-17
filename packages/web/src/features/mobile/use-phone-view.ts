import { useCallback, useSyncExternalStore } from 'react';
import type { TerminalTabView } from '@puddle/shared';
import { keyedStore } from '../chat/composer/keyed-store';
import { loadPhoneView, phoneViewKey, storePhoneView } from './phone-chat';

/** One choice per session for the whole window, read by the workspace and the phone pane. */
const viewStore = keyedStore<TerminalTabView | undefined>(
  (key) => loadPhoneView(key),
  (key, view) => storePhoneView(key, view),
);

/** Stores the phone's choice for a session from outside a component (a chat reveal, M10a). */
export function setPhoneViewChoice(session: string, view: TerminalTabView | undefined): void {
  viewStore.set(phoneViewKey(session), view);
}

/**
 * The phone's stored Chat or Terminal choice for a session (chat-mode C20),
 * undefined when none was made. The setter stores undefined for the view the
 * session would show anyway, so a later default or tab change still applies.
 */
export function usePhoneView(session: string | null) {
  const key = session === null ? null : phoneViewKey(session);
  const stored = useSyncExternalStore(
    useCallback(
      (listener: () => void) => (key === null ? () => {} : viewStore.subscribe(key, listener)),
      [key],
    ),
    () => (key === null ? undefined : viewStore.get(key)),
  );
  const store = useCallback(
    (view: TerminalTabView | undefined) => {
      if (key !== null) viewStore.set(key, view);
    },
    [key],
  );
  return { stored, store };
}
