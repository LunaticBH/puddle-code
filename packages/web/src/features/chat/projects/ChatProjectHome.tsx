import { useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { FileText, MessageSquarePlus, Search } from 'lucide-react';
import {
  HISTORY_SEARCH_LIMITS,
  normaliseHistorySearchQuery,
  type Account,
  type Project,
  type Session,
} from '@puddle/shared';
import { ControlTray } from '../../../components/ui/control-tray';
import { fieldSurface } from '../../../components/ui/recipes';
import { cn } from '../../../lib/utils';
import { relativeTime } from '../../history/history-logic';
import { sessionDisplayName } from '../../../lib/session-display';
import { SessionGlyph } from '../../status/SessionGlyph';
import {
  SessionActionsEllipsis,
  SessionContextMenu,
} from '../../workspace/sessions/SessionActions';
import { chatList, chatMatches } from './chat-projects';
import { shownStatus } from '../../workspace/sessions/shown-status';
import { useCurrentProfileId } from '../../profile/profile-store';
import { usePastChatsOffered } from '../../past-chats/archive/use-availability';
import { homeNeedsContinuedRead } from '../../past-chats/continue/empty-chat';
import { EmptyContinuedChatLine } from '../../past-chats/continue/EmptyContinuedChatLine';
import { useProjectContinued } from '../../past-chats/continue/queries';
import { HistoryResults } from '../../past-chats/search/HistoryResults';
import { openableHits, type HitDestination } from '../../past-chats/search/open-hit';
import { searchKeyAction } from '../../past-chats/search/search-keys';
import { SEARCH_LINES } from '../../past-chats/search/search-text';
import { useHistorySearch } from '../../past-chats/search/use-history-search';
import { useProjectMemoryOffered } from '../../project-memory/availability';
import { MemoryDisclosure } from './MemoryDisclosure';

/**
 * A chat project's home (chat-mode C32), shown in an empty pane of the
 * project: its chats newest first, a title search, New chat and the project's
 * instructions. Rename and archive are the session menu every other session
 * surface offers, so they call the existing routes. Opening a chat navigates
 * to it like a sidebar click.
 *
 * Past-chat search (memory and history M11b): from two characters, "In
 * messages" lists this project's message matches under the title rows, which
 * stay in the keystroke's own render. A project with no live chats has no
 * field, so its hook is disabled and holds no controller.
 *
 * Memory (memory and history M18b): a closed "Memory" disclosure under the
 * chats shows the project's memory folders and files where the host offers it.
 */
export function ChatProjectHome({
  project,
  sessions,
  accounts,
  onNewChat,
  onOpenInstructions,
  onArchived,
  sessionsKnown = false,
}: {
  project: Pick<Project, 'id' | 'name'>;
  /** Any sessions: the home keeps this project's own. */
  sessions: readonly Session[];
  /**
   * The project's whole session list has loaded (memory and history M17b).
   * Only then can the home tell that the project has no session at all.
   */
  sessionsKnown?: boolean;
  accounts: readonly Pick<Account, 'id' | 'label'>[];
  onNewChat: () => void;
  /** Absent when the instructions cannot be opened here. */
  onOpenInstructions?: () => void;
  onArchived?: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const queryRef = useRef(query);
  queryRef.current = query;
  const profileId = useCurrentProfileId();
  const offered = usePastChatsOffered();
  const memoryOffered = useProjectMemoryOffered();
  const navigate = useNavigate();
  const idPrefix = useId();
  const headingId = `${idPrefix}-in-messages`;
  const [, rendered] = useReducer((count: number) => count + 1, 0);
  const chats = useMemo(() => chatList(sessions, project.id), [sessions, project.id]);
  const { controller, snapshot } = useHistorySearch({
    profileId,
    scope: 'chats',
    project: project.id,
    enabled: offered.search && chats.length > 0,
  });
  // A continued project with no session at all (memory and history M17b).
  const asksContinued =
    offered.continue && homeNeedsContinuedRead(sessions, project.id, sessionsKnown);
  const continued = useProjectContinued(project.id, asksContinued);
  // The kept answer shows only while the project still has no session.
  const continuedShown = asksContinued && continued.isSuccess && continued.data.continued !== null;
  // A new controller continues the shown text. Keyed on the controller only:
  // with the text it would search on every keystroke.
  useLayoutEffect(() => {
    if (!controller) return;
    controller.setQuery(queryRef.current);
    // One more render in this commit, so its state is on screen before the browser paints.
    rendered();
  }, [controller]);
  const shown = chats.filter((session) => chatMatches(session, query));
  const accountLabel = new Map(accounts.map((account) => [account.id, account.label]));

  const messages =
    controller !== null &&
    normaliseHistorySearchQuery(query).length >= HISTORY_SEARCH_LIMITS.queryMinChars;
  const open = messages ? openableHits(snapshot.reply, offered.links) : [];
  const active = messages ? snapshot.active : null;
  const listShown = messages && snapshot.reply !== null && snapshot.reply.conversations.length > 0;
  const go = (destination: HitDestination) =>
    void navigate(destination.path, destination.state ? { state: destination.state } : undefined);
  const change = (text: string) => {
    setQuery(text);
    controller?.setQuery(text);
  };

  return (
    <section
      aria-label={`${project.name} chats`}
      data-chat-project-home={project.id}
      className="absolute inset-0 overflow-y-auto"
    >
      <div className="mx-auto flex w-full max-w-[46rem] flex-col gap-5 px-6 py-10">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="min-w-0 truncate text-lg font-semibold text-fg">{project.name}</h2>
          <ControlTray label="Chat project actions" motionId="chat-project-home">
            {onOpenInstructions && (
              <button
                type="button"
                onClick={onOpenInstructions}
                className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-fg transition-colors hover:bg-elevated"
              >
                <FileText className="size-3.5" />
                Instructions
              </button>
            )}
            <button
              type="button"
              onClick={onNewChat}
              className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-fg transition-colors hover:bg-elevated"
            >
              <MessageSquarePlus className="size-3.5" />
              New chat
            </button>
          </ControlTray>
        </header>

        {chats.length > 0 && (
          <label className={cn(fieldSurface, 'flex items-center gap-2 px-3')}>
            <Search className="size-4 shrink-0 text-fg-muted" />
            <input
              type="search"
              aria-label="Search chat titles"
              placeholder="Search chat titles…"
              value={query}
              {...(listShown ? { 'aria-controls': `${idPrefix}-list` } : {})}
              {...(active ? { 'aria-activedescendant': `${idPrefix}-hit-${active.index}` } : {})}
              onChange={(event) => change(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                const action = searchKeyAction(event.key, {
                  active: active?.index ?? null,
                  count: open.length,
                });
                if (action) {
                  event.preventDefault();
                  if (action.kind === 'move') controller?.moveActive(action.delta, open.length);
                  else if (action.kind === 'clear-active') controller?.clearActive();
                  else if (active) {
                    const entry = open[active.index];
                    if (entry) go(entry.destination);
                  }
                  return;
                }
                if (event.key === 'Escape' && query !== '') {
                  event.preventDefault();
                  change('');
                }
              }}
              className="h-[var(--ui-control-height)] min-w-0 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-fg-muted"
            />
          </label>
        )}

        {chats.length === 0 ? (
          <>
            <p className="text-sm text-fg-muted">No chats yet. Start one with New chat.</p>
            {continuedShown && <EmptyContinuedChatLine variant="home" />}
          </>
        ) : shown.length === 0 ? (
          <p className="text-sm text-fg-muted">No chat title matches.</p>
        ) : (
          <ul aria-label="Chats, newest first" className="flex flex-col">
            {shown.map((session) => (
              <li key={session.id}>
                <ChatRow
                  session={session}
                  account={
                    session.account_id === null ? undefined : accountLabel.get(session.account_id)
                  }
                  onArchived={onArchived}
                />
              </li>
            ))}
          </ul>
        )}

        {messages && (
          <div className="flex flex-col gap-2">
            <h3 id={headingId} className="px-3 text-xs font-medium text-fg-muted">
              {SEARCH_LINES.inMessages}
            </h3>
            <HistoryResults
              snapshot={snapshot}
              links={offered.links}
              idPrefix={idPrefix}
              look="page"
              inListbox={false}
              label={{ labelledBy: headingId }}
              onRetry={() => controller?.retry()}
              onOpen={go}
            />
          </div>
        )}

        {/* Keyed: the pane keeps this home mounted across projects, and each project's
            memory starts closed with nothing open. */}
        {memoryOffered && (
          <MemoryDisclosure key={project.id} projectId={project.id} accounts={accounts} />
        )}
      </div>
    </section>
  );
}

function ChatRow({
  session,
  account,
  onArchived,
}: {
  session: Session;
  account: string | undefined;
  onArchived?: (id: string) => void;
}) {
  const when = session.last_activity_at ?? session.updated_at;
  const details = [relativeTime(when), account].filter(Boolean).join(' · ');
  return (
    <SessionContextMenu session={session} onArchived={onArchived}>
      {(menu) => (
        <Link
          to={`/project/${session.project_id}/session/${session.id}`}
          data-chat-project-row={session.id}
          className="group relative flex items-center gap-3 rounded-[var(--ui-radius)] px-3 py-2.5 transition-colors hover:bg-elevated focus-visible:bg-elevated"
        >
          <SessionGlyph
            status={shownStatus(session)}
            kind={session.kind}
            agentType={session.agent_type}
            detectedAgentType={session.detected_agent_type}
            stale={session.stale_running}
          />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm text-fg">{sessionDisplayName(session)}</span>
            <span className="truncate text-2xs text-fg-muted">{details}</span>
          </span>
          {/* Floats over the row without moving its text. Kept visible while
              focused, while its menu is open and on touch screens. A click on
              the menu reaches the link through the portal, so it is stopped
              here: choosing Rename or Archive never opens the chat. */}
          <span
            onClick={(event) => event.preventDefault()}
            className="absolute right-2 top-1/2 z-10 -translate-y-1/2 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto group-focus-visible:opacity-100 group-focus-visible:pointer-events-auto has-[[data-state=open]]:opacity-100 has-[[data-state=open]]:pointer-events-auto pointer-coarse:opacity-100 pointer-coarse:pointer-events-auto"
          >
            <SessionActionsEllipsis menu={menu} />
          </span>
        </Link>
      )}
    </SessionContextMenu>
  );
}
