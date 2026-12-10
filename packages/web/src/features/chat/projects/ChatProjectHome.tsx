import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { FileText, MessageSquarePlus, Search } from 'lucide-react';
import type { Account, Project, Session } from '@puddle/shared';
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

/**
 * A chat project's home (chat-mode C32), shown in an empty pane of the
 * project: its chats newest first, a title search, New chat and the project's
 * instructions. Rename and archive are the session menu every other session
 * surface offers, so they call the existing routes. Opening a chat navigates
 * to it like a sidebar click.
 */
export function ChatProjectHome({
  project,
  sessions,
  accounts,
  onNewChat,
  onOpenInstructions,
  onArchived,
}: {
  project: Pick<Project, 'id' | 'name'>;
  /** Any sessions: the home keeps this project's own. */
  sessions: readonly Session[];
  accounts: readonly Pick<Account, 'id' | 'label'>[];
  onNewChat: () => void;
  /** Absent when the instructions cannot be opened here. */
  onOpenInstructions?: () => void;
  onArchived?: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const chats = useMemo(() => chatList(sessions, project.id), [sessions, project.id]);
  const shown = chats.filter((session) => chatMatches(session, query));
  const accountLabel = new Map(accounts.map((account) => [account.id, account.label]));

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
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && query !== '') {
                  event.preventDefault();
                  setQuery('');
                }
              }}
              className="h-[var(--ui-control-height)] min-w-0 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-fg-muted"
            />
          </label>
        )}

        {chats.length === 0 ? (
          <p className="text-sm text-fg-muted">No chats yet. Start one with New chat.</p>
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
