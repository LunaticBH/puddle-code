import { createContext } from 'react';
import type { PastChatLinkOpener } from './opener-core';

/**
 * The opener for links to past chats in the prose below (memory and history
 * M10c), or null where links are not offered. Chat prose links only under an
 * opener.
 */
export const PastChatLinksContext = createContext<PastChatLinkOpener | null>(null);
