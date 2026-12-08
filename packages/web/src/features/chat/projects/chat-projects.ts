import {
  DEFAULT_CHAT_PROJECTS_ROOT,
  supportsApplicationFeature,
  type AgentTerminalKind,
  type CreateChatProjectRequest,
  type CreateSessionRequest,
  type ProfileSettings,
  type Project,
  type ProjectColour,
  type Session,
  type TerminalTabView,
} from '@puddle/shared';
import { chatAgentSession } from '../availability';

/**
 * The minor that creates chat projects (28.55, chat-mode C30): `projects.kind`,
 * `POST /api/projects/chat` and the `chatProjectsRoot` setting.
 */
export const CHAT_PROJECTS_FEATURE = { major: 28, minor: 55 } as const;

/**
 * Whether this window offers "New chat project". The route creates folders on
 * the host and runs Git there, so remote leases are refused it (C30) and a
 * remote transport never offers it.
 */
export function chatProjectsOffered(
  protocol: { major: number; minor: number } | null | undefined,
  remote: boolean,
): boolean {
  return !remote && supportsApplicationFeature(protocol, CHAT_PROJECTS_FEATURE);
}

/**
 * What the dialogue's folder field shows: the profile's `chatProjectsRoot`, else
 * the host's real default. Never an empty field that stands for a default.
 */
export function chatProjectsRoot(
  settings: Pick<ProfileSettings, 'chatProjectsRoot'> | undefined,
): string {
  return settings?.chatProjectsRoot ?? DEFAULT_CHAT_PROJECTS_ROOT;
}

/**
 * The creation body. While the field still holds the configured root no
 * `parent` is sent, so the host creates that root when it is missing. An
 * edited field becomes `parent`, which must already exist on the host.
 */
export function chatProjectRequest(input: {
  profileId: string;
  name: string;
  root: string;
  configuredRoot: string;
  abbrev: string;
  /** Present only when the host takes a project colour. */
  colour?: ProjectColour | null;
}): CreateChatProjectRequest {
  const root = input.root.trim();
  return {
    profile_id: input.profileId,
    name: input.name.trim(),
    ...(root === input.configuredRoot ? {} : { parent: root }),
    ...(input.abbrev ? { abbrev: input.abbrev } : {}),
    ...(input.colour === undefined ? {} : { colour: input.colour }),
  };
}

/** A project from a daemon before 28.55 has no kind and is a code project. */
export function isChatProject(project: Pick<Project, 'kind'> | undefined): boolean {
  return project?.kind === 'chat';
}

const activity = (session: Session) =>
  Date.parse(session.last_activity_at ?? session.updated_at) || 0;

/**
 * A chat project's conversations as the home lists them: the project's live
 * sessions, newest activity first (the last update when there was no
 * activity), ties by id so the order never shuffles. Archived sessions stay in
 * the sidebar's archived list, and huddles are not chats.
 */
export function chatList(sessions: readonly Session[], projectId: string): Session[] {
  return sessions
    .filter(
      (session) =>
        session.project_id === projectId &&
        session.status !== 'archived' &&
        session.kind !== 'huddle',
    )
    .sort((a, b) => activity(b) - activity(a) || a.id.localeCompare(b.id));
}

/**
 * The title search: every word of the query appears in the chat's own title or
 * in the agent's title, ignoring case. Message text is phase 3's search.
 */
export function chatMatches(
  session: Pick<Session, 'title' | 'agent_title'>,
  query: string,
): boolean {
  const terms = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const text = [session.title ?? '', session.agent_title ?? ''].join(' ').toLocaleLowerCase();
  return terms.every((term) => text.includes(term));
}

/**
 * The body of a new chat or terminal in a chat project. Every chat shares the
 * project's one folder, so the branch, base branch and directory choices are
 * left out: the host refuses any other with 400 `chat_project_shared` (C30).
 */
export function chatSessionRequest(input: {
  projectId: string;
  kind: AgentTerminalKind;
  accountId?: number;
  skip?: boolean;
}): CreateSessionRequest {
  return {
    project_id: input.projectId,
    ...(input.kind === 'terminal'
      ? { kind: 'terminal' as const }
      : { account_id: input.accountId }),
    separate_branch: false,
    separate_worktree: false,
    ...(input.skip ? { skip_permissions: true } : {}),
  };
}

/**
 * How a newly created session's tab lands. A Claude chat in a chat project
 * opens in chat view whatever the default setting says. The default view is
 * stored as no choice, as everywhere else. Null leaves the tab as it would be.
 */
export function createdSessionView(
  session: Pick<Session, 'kind' | 'agent_type'>,
  project: Pick<Project, 'kind'> | undefined,
  defaultView: TerminalTabView,
): { stored: TerminalTabView | undefined } | null {
  if (!isChatProject(project) || !chatAgentSession(session)) return null;
  return { stored: defaultView === 'chat' ? undefined : 'chat' };
}
