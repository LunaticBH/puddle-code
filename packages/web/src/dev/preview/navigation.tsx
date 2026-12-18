import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import type { ChatReveal } from '../../features/chat/reveal/state';
import {
  conversationPath,
  type ConversationReveal,
} from '../../features/past-chats/conversation/path';

type PreviewChatReveal = (path: string, session: string, cursor: string) => void;
type PreviewConversation = (agent: string, ref: string, cursor?: string) => void;
type PreviewPush = (path: string) => void;

/**
 * The UI preview's hook for browser checks (memory and history M10a):
 * `__previewChatReveal(path, session, cursor)` navigates with a chat reveal's
 * router state, through the project router's push intercept as a real link's
 * or search hit's would. `__previewConversation(agent, ref, cursor?)` opens a
 * past conversation, at the entry the cursor names (memory and history M10b),
 * and `__previewPush(path)` pushes any path through the same intercept.
 * Rendered only in the preview, and removed on unmount.
 */
export function PreviewNavigation() {
  const navigate = useNavigate();
  useEffect(() => {
    const global = globalThis as {
      __previewChatReveal?: PreviewChatReveal;
      __previewConversation?: PreviewConversation;
      __previewPush?: PreviewPush;
    };
    const reveal: PreviewChatReveal = (path, session, cursor) =>
      void navigate(path, { state: { chatReveal: { session, cursor } } satisfies ChatReveal });
    global.__previewChatReveal = reveal;
    const conversation: PreviewConversation = (agent, ref, cursor) =>
      void navigate(
        conversationPath(agent, ref),
        cursor ? { state: { conversationReveal: cursor } satisfies ConversationReveal } : undefined,
      );
    global.__previewConversation = conversation;
    const push: PreviewPush = (path) => void navigate(path);
    global.__previewPush = push;
    return () => {
      if (global.__previewChatReveal === reveal) delete global.__previewChatReveal;
      if (global.__previewConversation === conversation) delete global.__previewConversation;
      if (global.__previewPush === push) delete global.__previewPush;
    };
  }, [navigate]);
  return null;
}
