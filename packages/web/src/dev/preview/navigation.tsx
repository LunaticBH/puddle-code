import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import type { ChatReveal } from '../../features/chat/reveal/state';

type PreviewChatReveal = (path: string, session: string, cursor: string) => void;

/**
 * The UI preview's hook for browser checks (memory and history M10a):
 * `__previewChatReveal(path, session, cursor)` navigates with a chat reveal's
 * router state, through the project router's push intercept as a real link's
 * or search hit's would. Rendered only in the preview, and removed on unmount.
 */
export function PreviewNavigation() {
  const navigate = useNavigate();
  useEffect(() => {
    const global = globalThis as { __previewChatReveal?: PreviewChatReveal };
    const reveal: PreviewChatReveal = (path, session, cursor) =>
      void navigate(path, { state: { chatReveal: { session, cursor } } satisfies ChatReveal });
    global.__previewChatReveal = reveal;
    return () => {
      if (global.__previewChatReveal === reveal) delete global.__previewChatReveal;
    };
  }, [navigate]);
  return null;
}
