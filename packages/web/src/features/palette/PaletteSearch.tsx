import { HISTORY_SEARCH_LIMITS, normaliseHistorySearchQuery } from '@puddle/shared';
import { HistoryResults } from '../past-chats/search/HistoryResults';
import type { HitDestination } from '../past-chats/search/open-hit';
import type { HistorySearch, HistorySearchSnapshot } from '../past-chats/search/search-controller';
import { SEARCH_LINES } from '../past-chats/search/search-text';

/**
 * The palette's "Search past chats" mode (memory and history M11b): a plain
 * block inside the command list, as path mode's is, so cmdk's "Nothing
 * matches." never shows. It only renders: the palette owns the controller and
 * the keys. Message hits only, because the current project's chats are
 * already in the command list.
 */
export function PaletteSearch({
  text,
  controller,
  snapshot,
  links,
  idPrefix,
  onOpen,
}: {
  text: string;
  controller: HistorySearch | null;
  snapshot: HistorySearchSnapshot;
  links: boolean;
  idPrefix: string;
  onOpen(destination: HitDestination): void;
}) {
  const idle = normaliseHistorySearchQuery(text).length < HISTORY_SEARCH_LIMITS.queryMinChars;
  return (
    <div data-palette-search="" className="px-1 py-1">
      {idle ? (
        <p className="px-2 py-2 text-xs text-fg-muted">{SEARCH_LINES.paletteIdle}</p>
      ) : (
        <HistoryResults
          snapshot={snapshot}
          links={links}
          idPrefix={idPrefix}
          inListbox
          look="menu"
          label={{ label: SEARCH_LINES.paletteGroup }}
          onRetry={() => controller?.retry()}
          // A pointer fires many moves: only a different hit becomes active.
          onPoint={(index) => {
            if (snapshot.active?.index !== index) controller?.setActive(index);
          }}
          onOpen={onOpen}
        />
      )}
    </div>
  );
}
