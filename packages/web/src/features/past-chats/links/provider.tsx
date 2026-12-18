import type { ReactNode } from 'react';
import { useInRouterContext } from 'react-router';
import { usePastChatsOffered } from '../archive/use-availability';
import { PastChatLinksContext } from './context';
import { usePastChatLinkOpener } from './use-opener';

interface Props {
  home: string | null;
  children: ReactNode;
}

/**
 * Offers links to past chats to the reading surface inside it (memory and
 * history M10c), only while the host offers them. `home` is the route of the
 * view that holds the surface. The value is the same opener for its life, and
 * the children are the caller's elements, so a navigation re-renders this
 * provider and nothing under it. Outside a router (a component fixture) there
 * is nowhere to navigate, so nothing links and nothing is asked.
 */
export function PastChatLinksProvider({ home, children }: Props) {
  if (!useInRouterContext()) return children;
  return <RoutedLinks home={home}>{children}</RoutedLinks>;
}

function RoutedLinks({ home, children }: Props) {
  const { links } = usePastChatsOffered();
  const opener = usePastChatLinkOpener(() => home);
  return (
    <PastChatLinksContext.Provider value={links ? opener : null}>
      {children}
    </PastChatLinksContext.Provider>
  );
}
