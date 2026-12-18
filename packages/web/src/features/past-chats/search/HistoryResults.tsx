import { useLayoutEffect } from 'react';
import type { HistorySearchHit } from '@puddle/shared';
import { menuRow, textAction } from '../../../components/ui/recipes';
import { cn } from '../../../lib/utils';
import { formatDate } from '../archive/archive-text';
import { openableHits, type HitDestination } from './open-hit';
import type { HistorySearchSnapshot } from './search-controller';
import { SEARCH_LINES, searchLines } from './search-text';
import { snippetParts } from './snippet';

export interface HistoryResultsProps {
  snapshot: HistorySearchSnapshot;
  /** Whether this window opens a conversation no chat holds (M10b). */
  links: boolean;
  /** The owning view's `useId`, so ids never collide between views. */
  idPrefix: string;
  onOpen(destination: HitDestination): void;
  onRetry(): void;
  /** The list's name. */
  label: { label: string } | { labelledBy: string };
  /**
   * True inside a list that is already a listbox (M11b's palette): the root is
   * a group, never a listbox, and conversations are not groups inside it.
   */
  inListbox?: boolean;
  /** `page` for a page's rows, `menu` for a menu's (M11b). */
  look: 'page' | 'menu';
  /** A pointer moved over an openable hit (`menu` only). */
  onPoint?(index: number): void;
}

const MARK = 'rounded-none bg-selection text-inherit';

const LOOK = {
  page: {
    hit: 'block cursor-pointer rounded-[var(--ui-radius)] px-3 py-2 transition-colors hover:bg-elevated',
    active: 'bg-elevated outline-2 outline-focus outline-offset-1',
    // The title row's and a closed hit's inset match an open hit's, so all three
    // texts start at one left edge (M11c).
    inset: 'px-3',
    meta: 'text-fg-muted',
    activeMeta: 'text-fg-muted',
    mark: MARK,
    retry: textAction,
  },
  menu: {
    hit: cn(menuRow, 'block'),
    active: 'bg-action text-action-ink',
    // `menuRow`'s own inset.
    inset: 'px-2',
    // On the action fill the role and date take its ink, as a palette row's icon does
    // (`CommandItem`). The selection fill barely shows on that fill or on the menu's own,
    // so a mark is also underlined in the text's colour (M11c).
    meta: 'text-fg-muted',
    activeMeta: 'text-action-ink',
    mark: cn(MARK, 'underline decoration-2 underline-offset-2'),
    retry: cn(textAction, 'hover:bg-action hover:text-action-ink'),
  },
} as const;

/**
 * A past-chat search's results (memory and history M11a): it renders a
 * snapshot and starts no request. Snippets are React text and `<mark>` only,
 * never HTML, Markdown or links. One live region holds the state line, the
 * notes and the coverage line. No virtual list: a reply holds at most 20
 * conversations of three hits.
 */
export function HistoryResults({
  snapshot,
  links,
  idPrefix,
  onOpen,
  onRetry,
  label,
  inListbox = false,
  look,
  onPoint,
}: HistoryResultsProps) {
  const lines = searchLines(snapshot);
  const reply = snapshot.reply;
  const open = openableHits(reply, links);
  const active = snapshot.active;
  const style = LOOK[look];

  // Keys keep the active hit in view. A new reply or a pointer never scrolls.
  useLayoutEffect(() => {
    if (!active || active.from !== 'keys') return;
    document
      .getElementById(`${idPrefix}-hit-${active.index}`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [active, idPrefix]);

  const name =
    'label' in label ? { 'aria-label': label.label } : { 'aria-labelledby': label.labelledBy };
  const status = (
    <div aria-live="polite" data-history-search-status="" className="flex flex-col gap-1">
      {lines.line && (
        <p data-history-search-line="" className="text-sm text-fg-secondary">
          {lines.line}
          {lines.retry && (
            <>
              {' '}
              <button type="button" className={style.retry} onClick={onRetry}>
                {SEARCH_LINES.retry}
              </button>
            </>
          )}
        </p>
      )}
      {lines.notes.map((note) => (
        <p key={note} data-history-search-note="" className="text-xs text-fg-muted">
          {note}
        </p>
      ))}
      {lines.coverage && (
        <p data-history-search-coverage="" className="text-xs text-fg-muted">
          {lines.coverage}
        </p>
      )}
    </div>
  );

  let openIndex = 0;
  const list =
    reply && reply.conversations.length > 0 ? (
      <div
        {...(inListbox ? {} : { role: 'listbox', id: `${idPrefix}-list`, ...name })}
        aria-busy={snapshot.pending || undefined}
        className={cn('flex flex-col gap-3', snapshot.pending && 'opacity-60')}
      >
        {reply.conversations.map((conversation, c) => {
          const titleId = `${idPrefix}-title-${c}`;
          const details = [
            conversation.updated ? formatDate(conversation.updated) : null,
            conversation.kind === 'archive' && snapshot.scope === 'all'
              ? SEARCH_LINES.claudeApp
              : null,
          ].filter((part): part is string => part !== null);
          return (
            <div
              key={c}
              data-history-conversation=""
              {...(inListbox
                ? { role: 'presentation' }
                : { role: 'group', 'aria-labelledby': titleId })}
              className="flex flex-col gap-0.5"
            >
              <div className={cn('flex min-w-0 items-baseline gap-2', style.inset)}>
                <span id={titleId} className="min-w-0 truncate text-sm text-fg">
                  <bdi>{conversation.title || SEARCH_LINES.untitled}</bdi>
                  {conversation.title_cut && (
                    <span className="text-fg-muted">{SEARCH_LINES.titleCut}</span>
                  )}
                </span>
                {details.length > 0 && (
                  <span className="shrink-0 text-2xs text-fg-muted">{details.join(' · ')}</span>
                )}
              </div>
              {conversation.hits.map((hit, h) => {
                const entry = open[openIndex];
                const opens = entry !== undefined && entry.conversation === c && entry.hit === h;
                if (!opens) {
                  return (
                    <div key={h} data-history-hit-closed="" className={cn('py-2', style.inset)}>
                      <HitText hit={hit} meta={style.meta} mark={style.mark} />
                      <p className="text-2xs text-fg-muted">
                        {links ? SEARCH_LINES.cannotOpen : SEARCH_LINES.needsNewerHost}
                      </p>
                    </div>
                  );
                }
                const index = openIndex;
                openIndex += 1;
                const isActive = active?.index === index;
                return (
                  <div
                    key={h}
                    id={`${idPrefix}-hit-${index}`}
                    role="option"
                    aria-selected={isActive}
                    {...(inListbox ? { 'aria-describedby': titleId } : {})}
                    data-history-hit=""
                    data-active={isActive ? '' : undefined}
                    className={cn(style.hit, isActive && style.active)}
                    onClick={() => onOpen(entry.destination)}
                    onPointerMove={look === 'menu' && onPoint ? () => onPoint(index) : undefined}
                  >
                    <HitText
                      hit={hit}
                      meta={isActive ? style.activeMeta : style.meta}
                      mark={style.mark}
                    />
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    ) : null;

  return (
    <div
      data-history-search=""
      {...(inListbox ? { role: 'group', ...name } : {})}
      className="flex flex-col gap-3"
    >
      {status}
      {list}
    </div>
  );
}

function HitText({ hit, meta, mark }: { hit: HistorySearchHit; meta: string; mark: string }) {
  return (
    <>
      <span className={cn('flex items-baseline gap-2 text-2xs', meta)}>
        <span>{SEARCH_LINES.roles[hit.role]}</span>
        {hit.at && <span>{formatDate(hit.at)}</span>}
      </span>
      <span className="block text-sm">
        <bdi>
          {snippetParts(hit.snippet, hit.marks).map((part, index) =>
            part.mark ? (
              <mark key={index} className={mark}>
                {part.text}
              </mark>
            ) : (
              part.text
            ),
          )}
        </bdi>
      </span>
    </>
  );
}
