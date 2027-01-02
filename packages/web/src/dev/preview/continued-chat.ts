import {
  SELF_PROTOCOL,
  HISTORY_CONTINUE_FEATURE,
  historyContinuedSchema,
  projectSchema,
  repoWithOrphansSchema,
  sessionSchema,
  type Project,
  type Session,
  type SessionStatus,
  type TranscriptEntry,
} from '@puddle/shared';
import { chatEntry, previewTranscriptReply } from './chat';
import { profile, version } from './data';
import { previewSocketSend } from './socket';

/**
 * The empty continued chat line in the UI preview (memory and history M17b).
 * Synthetic data only. A browser check turns it on before the page loads with
 * `sessionStorage['puddle-preview-continued-chat']`: `on` for the scenario,
 * `old-host` for the same with a host one fork counter below
 * `HISTORY_CONTINUE_FEATURE`. Unset, the preview is unchanged.
 *
 * Seven chat projects, `00000000d1` to `00000000d7`, answer the continued
 * read in each of its ways, and `00000000d1` holds a session for each state
 * the line cares about. `__previewContinued.set(name, { status?, entries? })`
 * changes one session by its short name, keeps the change in session storage
 * and sends the status event a host would, so the chat pulls again.
 */
const KEY = 'puddle-preview-continued-chat';
const STATE_KEY = `${KEY}-state`;
const AT = '2026-12-19T10:00:00.000Z';

const scenario = () =>
  typeof sessionStorage === 'undefined' ? '' : (sessionStorage.getItem(KEY) ?? '');
const enabled = () => scenario() === 'on' || scenario() === 'old-host';

type Read = 'whole' | 'null' | 'unavailable' | 'unsafe' | 'malformed';
/** Each project, by the way its continued read answers. */
const PROJECTS: ReadonlyArray<{ id: string; name: string; read: Read }> = [
  { id: '00000000d1', name: 'Continued notes', read: 'whole' },
  { id: '00000000d2', name: 'Continued plans', read: 'whole' },
  { id: '00000000d3', name: 'Plain chats', read: 'null' },
  { id: '00000000d4', name: 'Continued archive', read: 'whole' },
  { id: '00000000d5', name: 'Busy history', read: 'unavailable' },
  { id: '00000000d6', name: 'Unsafe history', read: 'unsafe' },
  { id: '00000000d7', name: 'Odd history', read: 'malformed' },
];

type Transcript = 'empty' | 'messages' | 'hidden' | 'missing' | 'unsupported';
/** The sessions by short name, with their full ids. */
export const CONTINUED_SESSIONS: Readonly<
  Record<string, { id: string; project: string; status: SessionStatus; transcript: Transcript }>
> = Object.freeze({
  'd1-wait': {
    id: '00000000-0000-4000-8000-0000000d1a01',
    project: '00000000d1',
    status: 'waiting_input',
    transcript: 'empty',
  },
  'd1-stop': {
    id: '00000000-0000-4000-8000-0000000d1a02',
    project: '00000000d1',
    status: 'exited',
    transcript: 'empty',
  },
  'd1-msgs': {
    id: '00000000-0000-4000-8000-0000000d1a03',
    project: '00000000d1',
    status: 'waiting_input',
    transcript: 'messages',
  },
  'd1-hidden': {
    id: '00000000-0000-4000-8000-0000000d1a04',
    project: '00000000d1',
    status: 'waiting_input',
    transcript: 'hidden',
  },
  'd1-unread': {
    id: '00000000-0000-4000-8000-0000000d1a05',
    project: '00000000d1',
    status: 'waiting_input',
    transcript: 'missing',
  },
  'd1-unstop': {
    id: '00000000-0000-4000-8000-0000000d1a06',
    project: '00000000d1',
    status: 'exited',
    transcript: 'missing',
  },
  'd1-unsup': {
    id: '00000000-0000-4000-8000-0000000d1a07',
    project: '00000000d1',
    status: 'waiting_input',
    transcript: 'unsupported',
  },
  'd1-run': {
    id: '00000000-0000-4000-8000-0000000d1a08',
    project: '00000000d1',
    status: 'running',
    transcript: 'empty',
  },
  'd1-start': {
    id: '00000000-0000-4000-8000-0000000d1a09',
    project: '00000000d1',
    status: 'starting',
    transcript: 'empty',
  },
  'd4-old': {
    id: '00000000-0000-4000-8000-0000000d4a01',
    project: '00000000d4',
    status: 'archived',
    transcript: 'messages',
  },
});

interface Change {
  status?: SessionStatus;
  entries?: number;
  last_activity_at?: string;
}
const changes = (): Record<string, Change> => {
  const raw = typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem(STATE_KEY);
  return raw === null ? {} : (JSON.parse(raw) as Record<string, Change>);
};

const projects = (): Project[] =>
  PROJECTS.map((entry, index) =>
    projectSchema.parse({
      id: entry.id,
      profile_id: profile.id,
      repo_id: 201 + index,
      name: entry.name,
      kind: 'chat',
      abbrev: `CN${index + 1}`,
      created_at: AT,
      updated_at: AT,
    }),
  );

function session(name: string): Session {
  const fixed = CONTINUED_SESSIONS[name]!;
  const change = changes()[name] ?? {};
  const index = PROJECTS.findIndex((entry) => entry.id === fixed.project);
  return sessionSchema.parse({
    id: fixed.id,
    project_id: fixed.project,
    account_id: null,
    worktree_path: `/preview/puddle-chats/continued-${index + 1}`,
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    kind: 'agent',
    agent_type: 'claude-code',
    agent_session_ref: fixed.transcript === 'messages' ? `preview-${name}` : null,
    title: `Chat ${name}`,
    status: change.status ?? fixed.status,
    skip_permissions: false,
    created_at: AT,
    updated_at: AT,
    last_activity_at: change.last_activity_at ?? AT,
  });
}

/** The scenario's projects, for the preview's project list. */
export function continuedChatProjects(): Project[] {
  return enabled() ? projects() : [];
}

/** The scenario's sessions, archived included, for `/api/sessions`. */
export function continuedChatSessions(): Session[] {
  return enabled() ? Object.keys(CONTINUED_SESSIONS).map(session) : [];
}

/** The scenario's chat folders, for `/api/repos`. */
export function continuedChatRepos() {
  if (!enabled()) return [];
  return projects().map((project, index) =>
    repoWithOrphansSchema.parse({
      id: project.repo_id,
      path: `/preview/puddle-chats/continued-${index + 1}`,
      default_base_branch: '',
      onboarding_notes: null,
      fetch_enabled: false,
      last_fetched_at: null,
      orphan_worktrees: [],
    }),
  );
}

/** The scenario's projects as catalogue rows. */
export function continuedChatCatalogue() {
  const sessions = continuedChatSessions();
  return continuedChatProjects().map((project, index) => {
    const own = sessions.filter((s) => s.project_id === project.id);
    return {
      project,
      repo_path: `/preview/puddle-chats/continued-${index + 1}`,
      sessions: {
        total: own.filter((s) => s.status !== 'archived').length,
        running: own.filter((s) => s.status === 'running').length,
        waiting_input: own.filter((s) => s.status === 'waiting_input').length,
        interrupted: own.filter((s) => s.status === 'interrupted').length,
      },
    };
  });
}

/** An older host under `old-host`, else null. */
export function previewContinuedChatVersion(): Response | null {
  if (scenario() !== 'old-host') return null;
  return Response.json({
    ...version,
    protocol: { ...SELF_PROTOCOL, fork: HISTORY_CONTINUE_FEATURE.fork - 1 },
  });
}

const refuse = (status: number, code: string) =>
  Response.json({ error: { code, message: `Refused: ${code}` } }, { status });

/** `count` synthetic entries, a question then an answer. */
function messages(count: number): TranscriptEntry[] {
  return Array.from({ length: count }, (_, line) =>
    line % 2 === 0
      ? chatEntry.user(`q${line}`, line, `Sample question ${line / 2 + 1}`)
      : chatEntry.assistant(`a${line}`, line, `Sample answer ${(line + 1) / 2}.`, `msg-${line}`),
  );
}

async function transcript(name: string, search: URLSearchParams): Promise<Response> {
  const fixed = CONTINUED_SESSIONS[name]!;
  const count = changes()[name]?.entries;
  if (count !== undefined && count > 0) return previewTranscriptReply(messages(count), search);
  switch (fixed.transcript) {
    case 'missing':
      return refuse(404, 'transcript_unavailable');
    case 'unsupported':
      return refuse(404, 'transcript_unsupported');
    case 'messages':
      return previewTranscriptReply(messages(2), search);
    case 'hidden': {
      const page = (await previewTranscriptReply([], search).json()) as Record<string, unknown>;
      return Response.json({ ...page, hidden: 2, hidden_types: { system: 2 } });
    }
    case 'empty':
      return previewTranscriptReply([], search);
  }
}

function continued(projectId: string): Response {
  // Counted per project, so a browser check can wait for a refusal to land before it asserts
  // that no line shows.
  const answered = ((
    globalThis as { __previewContinuedAnswered?: Record<string, number> }
  ).__previewContinuedAnswered ??= {});
  answered[projectId] = (answered[projectId] ?? 0) + 1;
  const entry = PROJECTS.find((candidate) => candidate.id === projectId);
  // Any other project is not a chat project here: answered at once, as a host does.
  if (!entry || entry.read === 'null')
    return Response.json(historyContinuedSchema.parse({ continued: null }));
  switch (entry.read) {
    case 'unavailable':
      return refuse(503, 'history_unavailable');
    case 'unsafe':
      return refuse(409, 'history_path_unsafe');
    case 'malformed':
      return Response.json({ continued: { uuid: 'not a uuid' } });
    case 'whole':
      return Response.json(
        historyContinuedSchema.parse({
          continued: { uuid: '00000000-0000-4000-8000-0000000000d1', built_at: AT },
        }),
      );
  }
}

/** The scenario's own routes, else null for the preview's. */
export async function previewContinuedChatAnswer(
  method: string,
  url: URL,
): Promise<Response | null> {
  if (!enabled() || method !== 'GET') return null;
  const route = url.pathname;
  const read = /^\/api\/projects\/([0-9a-f]{10})\/continued$/.exec(route);
  if (read) return continued(read[1]!);
  const detail = /^\/api\/projects\/([0-9a-f]{10})$/.exec(route);
  const project = detail ? continuedChatProjects().find((p) => p.id === detail[1]) : undefined;
  if (project) {
    return Response.json({
      project,
      sessions: continuedChatSessions().filter((s) => s.project_id === project.id),
    });
  }
  const pages = /^\/api\/sessions\/([^/]+)\/transcript$/.exec(route);
  const name = pages
    ? Object.keys(CONTINUED_SESSIONS).find((key) => CONTINUED_SESSIONS[key]!.id === pages[1])
    : undefined;
  if (name) return transcript(name, url.searchParams);
  return null;
}

/** A browser check's hook: changes one session and sends its status event. */
function set(name: string, change: { status?: SessionStatus; entries?: number }): void {
  if (!enabled() || !Object.hasOwn(CONTINUED_SESSIONS, name)) return;
  const all = changes();
  // A new time on every call, so the chat pulls again even when only entries changed.
  const at = new Date().toISOString();
  all[name] = { ...all[name], ...change, last_activity_at: at };
  sessionStorage.setItem(STATE_KEY, JSON.stringify(all));
  const row = session(name);
  previewSocketSend({ t: 'status', session: row.id, status: row.status, last_activity_at: at });
}

// Only in the preview: this module is reached through the preview's requests.
(globalThis as { __previewContinued?: { set: typeof set } }).__previewContinued = { set };
