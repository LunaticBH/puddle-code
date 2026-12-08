import { createContext, useContext, type ComponentProps } from 'react';
import { ChatProjectHome } from './ChatProjectHome';

export type ChatProjectHomeTarget = ComponentProps<typeof ChatProjectHome>;

/**
 * What an empty pane shows in a chat project (chat-mode C32). The workspace
 * provides it while the routed project is a chat project, so the tiling tree
 * needs no new props. Null everywhere else.
 */
export const ChatProjectHomeContext = createContext<ChatProjectHomeTarget | null>(null);

export function useChatProjectHome(): ChatProjectHomeTarget | null {
  return useContext(ChatProjectHomeContext);
}
