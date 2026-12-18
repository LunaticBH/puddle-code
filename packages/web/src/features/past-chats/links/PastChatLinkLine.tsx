import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useSyncExternalStore,
  type RefObject,
} from 'react';
import { textAction } from '../../../components/ui/recipes';
import { PAST_CHAT_LINK_LINES } from './messages';
import type { PastChatLinkOpener } from './opener-core';

/**
 * One prose block's line about the link to a past chat it asked for (memory
 * and history M10c). It listens to its own owner only, so a click re-renders
 * this line and the line it clears, nothing else. The status region always
 * exists, so assistive technology hears the line when it appears, and takes
 * no height while empty.
 */
export function PastChatLinkLine({
  opener,
  owner,
  body,
  html,
}: {
  opener: PastChatLinkOpener;
  owner: string;
  body: RefObject<HTMLElement | null>;
  /** The block's markup. A replaced markup marks its looking anchor again. */
  html: unknown;
}) {
  const subscribe = useCallback(
    (onChange: () => void) => opener.subscribe(owner, onChange),
    [opener, owner],
  );
  const status = useSyncExternalStore(
    subscribe,
    () => opener.statusOf(owner),
    () => opener.statusOf(owner),
  );

  useLayoutEffect(() => {
    const anchors = body.current?.querySelectorAll<HTMLElement>('a[data-puddle-link]') ?? [];
    const looking = status?.kind === 'looking' ? status.link : null;
    for (const anchor of anchors) {
      if (looking !== null && anchor.dataset.puddleLink === looking)
        anchor.setAttribute('aria-busy', 'true');
      else anchor.removeAttribute('aria-busy');
    }
  }, [body, status, html]);

  // A block that goes stops asking: its request is aborted and its line cleared.
  useEffect(() => () => opener.release(owner), [opener, owner]);

  const kind = status?.kind ?? null;
  return (
    <>
      <p
        role="status"
        data-past-chat-link-line={kind ?? ''}
        className="mt-1 text-xs text-fg-muted empty:mt-0"
      >
        {kind === null ? null : PAST_CHAT_LINK_LINES[kind]}
      </p>
      {kind === 'moved' ? (
        <button
          type="button"
          data-past-chat-link-open-conversation=""
          className={textAction}
          onClick={() => opener.openConversation(owner)}
        >
          {PAST_CHAT_LINK_LINES.openConversation}
        </button>
      ) : null}
    </>
  );
}
