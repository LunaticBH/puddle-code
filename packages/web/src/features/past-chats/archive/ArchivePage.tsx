import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router';
import type { HistoryArchiveChat } from '@puddle/shared';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { Label } from '../../../components/ui/label';
import { wsManager } from '../../../lib/transport/ws';
import { useCurrentProfileId } from '../../profile/profile-store';
import { useDocumentTitle } from '../../shell/title/document-title';
import { useArchiveSearch } from './ArchiveMessages';
import { ImportDialog } from './ImportDialog';
import { ImportProgress } from './ImportProgress';
import { archiveErrorSentence, formatDate } from './archive-text';
import { ArchiveList, rebuiltNotice } from './list-controller';
import { listChats } from './requests';
import { usePastChatsOffered } from './use-availability';
import { useImport } from './use-import';

/** Each row's fixed height: rows sit at `index * ROW_PX`, so dropping a page never moves the rest. */
const ROW_PX = 56;

/**
 * The Claude app archive's list (application 28.88, memory and history M7):
 * the host's order and paging, a title filter answered by the host, and a
 * bounded window of rows however many chats there are.
 */
export function ArchivePage() {
  const profileId = useCurrentProfileId();
  const offered = usePastChatsOffered();
  useDocumentTitle('page', 'Claude app chats');
  if (!profileId) return null;
  if (!offered.archive) {
    return (
      <p className="mx-auto mt-16 max-w-md text-center text-sm text-fg-muted">
        The Claude app archive is not available on this connection.
      </p>
    );
  }
  return (
    <ArchiveView
      key={profileId}
      profileId={profileId}
      canImport={offered.import}
      canSearch={offered.search}
      links={offered.links}
    />
  );
}

function ArchiveView({
  profileId,
  canImport,
  canSearch,
  links,
}: {
  profileId: string;
  canImport: boolean;
  canSearch: boolean;
  links: boolean;
}) {
  const [list] = useState(
    () =>
      new ArchiveList(profileId, {
        load: (query, signal) => listChats(profileId, query, signal),
        wait: (ms, run) => {
          const timer = setTimeout(run, ms);
          return () => clearTimeout(timer);
        },
      }),
  );
  const view = useSyncExternalStore(list.subscribe, list.getSnapshot, list.getSnapshot);
  const { store, snapshot: importing } = useImport(profileId);
  const [importOpen, setImportOpen] = useState(false);
  const scroller = useRef<HTMLDivElement | null>(null);
  const empty = view.status === 'ready' && view.total === 0;
  // Declared above `check`: its layout effect restores the list's place first.
  const search = useArchiveSearch({
    profileId,
    list,
    scroller,
    offered: canSearch,
    empty,
    links,
  });
  const { messagesRef, changedRef } = search;

  useEffect(() => {
    list.start();
    // Only while this page is mounted: no listener outlives it. In Messages the
    // list asks nothing: the event is noted for the return to Titles. Over an
    // empty archive the list takes it in either mode, so an import shows. The mode
    // is read through a ref, never a key: this effect's cleanup disposes the list.
    const stop = wsManager.onHistory((event) => {
      if (event.t !== 'history-changed') return;
      if (!messagesRef.current) list.historyChanged(event.profile_id);
      else if (event.profile_id === profileId) changedRef.current = true;
    });
    return () => {
      stop();
      list.dispose();
    };
  }, [list]);

  // Ask for the next or previous page as the scroll nears the held rows' ends.
  const check = () => {
    const element = scroller.current;
    if (search.messages || !element || view.status !== 'ready') return;
    const top = element.scrollTop;
    const bottom = top + element.clientHeight;
    const start = view.offset * ROW_PX;
    const end = (view.offset + view.rows.length) * ROW_PX;
    const margin = element.clientHeight * 2;
    if (view.hasNext && bottom > end - margin) list.loadNext();
    else if (view.hasPrevious && top < start + margin) list.loadPrevious();
  };
  // A page that arrived may leave the view still near an end (a scrollbar
  // dragged far): check again after each change, never on a timer.
  useLayoutEffect(check);

  const matched = view.matched ?? 0;
  const after = view.hasNext ? Math.max(0, matched - view.offset - view.rows.length) : 0;
  const notice = view.rebuilt ? rebuiltNotice(view.rebuilt) : null;
  // Messages counts the archive's chats only, never "N of M".
  const filtered = view.query !== '' && !search.messages;

  return (
    <div data-archive-page="" className="flex h-full flex-col">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-3 px-6 pt-6">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h1 className="text-base font-semibold text-fg">Claude app chats</h1>
          <div className="flex items-center gap-3">
            {view.total !== null && (
              <span data-archive-counts="" className="text-xs tabular-nums text-fg-muted">
                {filtered
                  ? `${view.matched!.toLocaleString('en-GB')} of ${view.total.toLocaleString('en-GB')}`
                  : view.total.toLocaleString('en-GB')}{' '}
                {view.total === 1 && !filtered ? 'chat' : 'chats'}
              </span>
            )}
            {canImport && (
              <Button type="button" size="sm" onClick={() => setImportOpen(true)}>
                Import
              </Button>
            )}
          </div>
        </div>
        <ImportProgress store={store} snapshot={importing} />
        {notice && (
          <p data-archive-rebuilt="" className="text-xs text-fg-secondary">
            {notice}
          </p>
        )}
        {!empty && (
          <div className="flex items-center gap-2">
            {search.tray ?? (
              <Label htmlFor="archive-filter" className="shrink-0 text-xs text-fg-secondary">
                Title
              </Label>
            )}
            <Input
              id="archive-filter"
              data-archive-filter=""
              value={search.text}
              maxLength={200}
              spellCheck={false}
              {...search.field}
            />
          </div>
        )}
      </div>
      <div
        ref={scroller}
        onScroll={check}
        data-archive-scroller=""
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto w-full max-w-4xl px-6 py-3">
          {search.results}
          {!search.messages && view.status === 'error' && (
            <p data-archive-error="" className="text-sm text-fg-secondary">
              {archiveErrorSentence(view.error)}{' '}
              <button type="button" className="text-fg underline" onClick={() => list.retry()}>
                Retry
              </button>
            </p>
          )}
          {empty && (
            <p data-archive-empty="" className="mt-10 text-center text-sm text-fg-muted">
              No Claude app chats yet.{' '}
              {canImport && (
                <button
                  type="button"
                  className="text-fg underline"
                  onClick={() => setImportOpen(true)}
                >
                  Import an export
                </button>
              )}
            </p>
          )}
          {!search.messages && view.status === 'ready' && filtered && matched === 0 && (
            <p className="text-sm text-fg-muted">No chat titles match.</p>
          )}
          {!search.messages && view.status !== 'error' && view.rows.length > 0 && (
            <div
              data-archive-rows=""
              style={{ paddingTop: view.offset * ROW_PX, paddingBottom: after * ROW_PX }}
            >
              {view.rows.map((chat) => (
                <ChatRow key={chat.uuid} chat={chat} />
              ))}
            </div>
          )}
        </div>
      </div>
      {canImport && (
        <ImportDialog profileId={profileId} open={importOpen} onOpenChange={setImportOpen} />
      )}
    </div>
  );
}

function ChatRow({ chat }: { chat: HistoryArchiveChat }) {
  const details = [
    chat.updated ? formatDate(chat.updated) : null,
    `${chat.messages.toLocaleString('en-GB')} ${chat.messages === 1 ? 'message' : 'messages'}`,
    chat.artifacts > 0
      ? `${chat.artifacts.toLocaleString('en-GB')} ${chat.artifacts === 1 ? 'artifact' : 'artifacts'}`
      : null,
    chat.account ? chat.account.label : null,
    chat.continued.length > 0
      ? `continued in ${chat.continued.length}${chat.continued_cut ? '+' : ''} ${
          chat.continued.length === 1 && !chat.continued_cut ? 'project' : 'projects'
        }`
      : null,
    chat.superseded > 0
      ? `${chat.superseded.toLocaleString('en-GB')} older ${chat.superseded === 1 ? 'copy' : 'copies'} kept`
      : null,
  ].filter((part): part is string => part !== null);
  return (
    <Link
      to={`/archive/${chat.uuid}`}
      data-archive-row={chat.uuid}
      style={{ height: ROW_PX }}
      className="flex flex-col justify-center rounded-[var(--ui-radius)] px-3 transition-colors hover:bg-elevated"
    >
      <span className="truncate text-sm text-fg">
        {chat.title || 'Untitled chat'}
        {chat.title_cut && <span className="text-fg-muted"> (title cut)</span>}
      </span>
      <span className="truncate text-2xs text-fg-muted">{details.join(' · ')}</span>
    </Link>
  );
}
