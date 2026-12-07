import { createContext } from 'react';

/**
 * Whether inline chat frames load their documents through `/preview.html`
 * (chat-mode C19), as the HTML preview does on mobile. The remote app's own
 * policy refuses `srcdoc` frames, so a surface served under it must provide
 * true. No surface does yet: the phone layout (C20) and the remote app (C33)
 * offer no chat. Kept apart from `InlineHtml` so a provider needs none of the
 * prose renderer's chunk.
 */
export const ChatFrameShell = createContext(false);
