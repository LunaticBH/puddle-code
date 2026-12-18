import {
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { useNavigate } from 'react-router';
import { HISTORY_SEARCH_LIMITS, normaliseHistorySearchQuery } from '@puddle/shared';
import { ControlTray } from '../../../components/ui/control-tray';
import { HistoryResults } from '../search/HistoryResults';
import {
  clearArchiveSearch,
  readArchiveSearch,
  writeArchiveSearch,
} from '../search/archive-search';
import { openableHits, type HitDestination } from '../search/open-hit';
import { searchKeyAction } from '../search/search-keys';
import { SEARCH_LINES } from '../search/search-text';
import { useHistorySearch } from '../search/use-history-search';
import type { ArchiveList } from './list-controller';

type Mode = 'titles' | 'messages';

// Fill, hover and the pressed colours come from the tray's own styles.
const modeButton = 'px-2 text-xs transition-colors';

/** What the archive page needs to show its Titles and Messages choice. */
export interface ArchiveSearchView {
  /** Messages is chosen (and offered). */
  messages: boolean;
  text: string;
  /** The Titles and Messages tray, or null without search (M7's "Title" label stays). */
  tray: ReactNode;
  /** The field's props beyond M7's. */
  field: {
    onChange(event: ChangeEvent<HTMLInputElement>): void;
    onKeyDown(event: KeyboardEvent<HTMLInputElement>): void;
    'aria-label'?: string;
    'aria-controls'?: string;
    'aria-activedescendant'?: string;
  };
  /** The message search's results, shown in the scroller in place of the rows. */
  results: ReactNode;
  /**
   * Messages is chosen over a non-empty archive: a `history-changed` for the
   * profile waits for the return to Titles. Over an empty archive the list takes it.
   */
  messagesRef: RefObject<boolean>;
  changedRef: RefObject<boolean>;
}

/**
 * The archive page's Titles and Messages choice (memory and history M11a).
 * Titles is M7's title filter, unchanged. Messages searches the archive's
 * messages and asks the list nothing. Its text is kept on the page's history
 * entry when a hit opens, so Back returns to it. The layout effect here runs
 * before the page's own `check`, so a return to Titles restores the list's
 * place before `check` reads it.
 */
export function useArchiveSearch({
  profileId,
  list,
  scroller,
  offered,
  empty,
  links,
}: {
  profileId: string;
  list: ArchiveList;
  scroller: RefObject<HTMLDivElement | null>;
  offered: boolean;
  empty: boolean;
  links: boolean;
}): ArchiveSearchView {
  const navigate = useNavigate();
  const idPrefix = useId();
  // Read from the live entry, never the router's location, which keeps an older
  // state after a raw replaceState.
  const [restored] = useState(() =>
    offered ? readArchiveSearch((window.history.state as { usr?: unknown } | null)?.usr) : null,
  );
  const [mode, setMode] = useState<Mode>(restored !== null ? 'messages' : 'titles');
  const [text, setText] = useState(restored ?? '');
  const messages = offered && mode === 'messages';
  const textRef = useRef(text);
  // Over an empty archive the page is M7's empty page in either mode, so its list
  // still takes `history-changed`: an import there must show its chats.
  const listPaused = messages && !empty;
  const messagesRef = useRef(listPaused);
  messagesRef.current = listPaused;
  const changedRef = useRef(false);
  const savedTop = useRef<number | null>(null);
  const [, rendered] = useReducer((count: number) => count + 1, 0);
  const { controller, snapshot } = useHistorySearch({
    profileId,
    scope: 'archive',
    project: null,
    enabled: messages && !empty,
  });

  // The list's place across Messages: 0 on entering, the saved place on leaving.
  const shown = useRef(messages);
  useLayoutEffect(() => {
    if (shown.current === messages) return;
    shown.current = messages;
    const element = scroller.current;
    if (messages) {
      if (element) element.scrollTop = 0;
      return;
    }
    const saved = savedTop.current;
    const changed = changedRef.current;
    savedTop.current = null;
    changedRef.current = false;
    if (textRef.current !== list.getSnapshot().filter) {
      // The saved place belonged to another list.
      if (element) element.scrollTop = 0;
      list.setFilter(textRef.current);
      return;
    }
    if (element) element.scrollTop = saved ?? 0;
    if (changed) list.retry();
  }, [messages, list, scroller]);

  // A new controller continues the shown text with one search at once, a
  // deliberate act. Keyed on the controller only: with the text it would send
  // a search on every keystroke.
  useLayoutEffect(() => {
    if (!controller) return;
    controller.setQuery(textRef.current, { now: true });
    // One more render in this commit, so "Searching…" is on screen before the browser paints.
    rendered();
  }, [controller]);

  const choose = (next: Mode) => {
    if (next === mode) return;
    if (next === 'messages') savedTop.current = scroller.current?.scrollTop ?? 0;
    // A later Back must not return to Messages.
    else clearArchiveSearch();
    setMode(next);
  };

  const open = openableHits(snapshot.reply, links);
  const go = (destination: HitDestination) => {
    writeArchiveSearch(textRef.current);
    navigate(destination.path, destination.state ? { state: destination.state } : undefined);
  };

  const listShown =
    messages && !empty && snapshot.reply !== null && snapshot.reply.conversations.length > 0;
  const active = snapshot.active;
  const field: ArchiveSearchView['field'] = {
    onChange: (event) => {
      const value = event.target.value;
      textRef.current = value;
      setText(value);
      if (!messages) {
        list.setFilter(value);
        return;
      }
      controller?.setQuery(value);
      if (value === '') clearArchiveSearch();
    },
    onKeyDown: (event) => {
      if (!messages || !controller || event.nativeEvent.isComposing) return;
      const action = searchKeyAction(event.key, {
        active: active?.index ?? null,
        count: open.length,
      });
      if (!action) return;
      event.preventDefault();
      if (action.kind === 'move') controller.moveActive(action.delta, open.length);
      else if (action.kind === 'clear-active') controller.clearActive();
      else if (active) {
        const entry = open[active.index];
        if (entry) go(entry.destination);
      }
    },
    ...(offered
      ? { 'aria-label': messages ? SEARCH_LINES.searchMessages : SEARCH_LINES.searchTitles }
      : {}),
    ...(listShown ? { 'aria-controls': `${idPrefix}-list` } : {}),
    ...(messages && active ? { 'aria-activedescendant': `${idPrefix}-hit-${active.index}` } : {}),
  };

  const tray = offered ? (
    <ControlTray label={SEARCH_LINES.searchIn} variant="actions">
      <button
        type="button"
        data-archive-mode="titles"
        aria-pressed={!messages}
        className={modeButton}
        onClick={() => choose('titles')}
      >
        {SEARCH_LINES.titles}
      </button>
      <button
        type="button"
        data-archive-mode="messages"
        aria-pressed={messages}
        className={modeButton}
        onClick={() => choose('messages')}
      >
        {SEARCH_LINES.messages}
      </button>
    </ControlTray>
  ) : null;

  const idle = normaliseHistorySearchQuery(text).length < HISTORY_SEARCH_LIMITS.queryMinChars;
  const results =
    messages && !empty ? (
      <div data-archive-messages="" className="flex flex-col gap-3">
        {idle && <p className="text-sm text-fg-muted">{SEARCH_LINES.paletteIdle}</p>}
        <HistoryResults
          snapshot={snapshot}
          links={links}
          idPrefix={idPrefix}
          onOpen={go}
          onRetry={() => controller?.retry()}
          label={{ label: SEARCH_LINES.matches }}
          look="page"
        />
      </div>
    ) : null;

  return { messages, text, tray, field, results, messagesRef, changedRef };
}
