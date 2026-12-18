import { createContext } from 'react';

/**
 * Whether the view around the chat's items has a terminal to point at
 * (memory and history M10b). A session's chat does, so item notes say the
 * terminal holds what they cut. A read-only conversation has none, so its
 * notes say only what they show. Provided by `ChatReader`.
 */
export const ChatTerminalContext = createContext(true);
