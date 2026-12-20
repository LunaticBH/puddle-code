import {
  UNTITLED_SESSION,
  accountSchema,
  artifactChatSchema,
  projectSchema,
  repoWithOrphansSchema,
  sessionSchema,
  type Project,
  type Session,
  type SessionStatus,
} from '@puddle/shared';
import { profile, sessions as sampleSessions } from './data';
import { previewSocketSend } from './socket';

/**
 * The Artifacts navigator in the UI preview (artifacts and schedules A2).
 * Synthetic data only. A browser check turns it on before the page loads with
 * `sessionStorage['puddle-preview-artifacts'] = 'on'`. Unset, the preview is
 * unchanged.
 *
 * One chat project, `00000000a1`, whose `artifacts/INDEX.md` is shaped like the
 * index phase 3's continue leaves behind: recovered copies with an empty
 * Publishing account, one with a `claude.ai/artifact/<id>` link and one not
 * yet published, beside rows a chat wrote, an artifact republished on the
 * other account, a row with no local copy, a short row and a second table.
 * `__previewArtifacts.write(text)` replaces the index and
 * `__previewArtifacts.turnEnd(status)` sends the status event a host sends
 * when the project's chat ends a turn. `__previewArtifacts.otherTurnEnd(status)`
 * sends the same for a session of the sample project, which must read nothing
 * here. `__previewArtifactReads` counts reads of the index.
 *
 * Row actions (A4): the profile has two logged-in Claude Code accounts, `work`
 * and `personal`. The artifact chat route answers with a new chat in the
 * project and records each body in `__previewArtifactChats`.
 * `__previewArtifacts.loseNext()` makes the next one answer as a lost reply.
 */
const KEY = 'puddle-preview-artifacts';
const INDEX_KEY = `${KEY}-index`;
const AT = '2026-12-19T10:00:00.000Z';
const FOLDER = '/preview/puddle-chats/artifact-notes';
const INDEX_PATH = 'artifacts/INDEX.md';

/** The index as phase 3 and later chats leave it. Line 12 is short by one cell. */
export const PREVIEW_ARTIFACT_INDEX = [
  '# Artifacts',
  '',
  '| Title | Local file | Link | Publishing account |',
  '| --- | --- | --- | --- |',
  '| Reading plan | artifacts/1-reading-plan.html | https://claude.ai/artifact/reading-plan-01 |  |',
  '| Book map | artifacts/2-book-map.jsx |  |  |',
  '| Summer list | artifacts/summer-list.html | https://claude.ai/code/artifact/0b5c2a8e-1f2d-4c3b-9a8e-7d6c5b4a3f21 | work |',
  '| Notes for later | artifacts/notes.md |  |  |',
  '| Shared shelf |  | https://claude.ai/code/artifact/5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a | work |',
  '| Summer list | artifacts/summer-list.html | https://claude.ai/code/artifact/7e1d2c3b-4a5f-4e6d-8c7b-9a0f1e2d3c4b | personal |',
  '| Library hours | artifacts/hours.html | https://example.org/hours | work |',
  '| Broken row | artifacts/broken.html |',
  '',
  '| Book | Pages |',
  '| --- | --- |',
  '| A novel | 300 |',
  '',
].join('\n');

/** The local copies the index names, so a row's file opens. */
const COPIES = new Map<string, string>([
  ['artifacts/1-reading-plan.html', '<!doctype html>\n<h1>Reading plan</h1>\n'],
  ['artifacts/2-book-map.jsx', 'export default function BookMap() {\n  return null;\n}\n'],
  ['artifacts/summer-list.html', '<!doctype html>\n<h1>Summer list</h1>\n'],
  ['artifacts/notes.md', '# Notes for later\n'],
  ['artifacts/hours.html', '<!doctype html>\n<h1>Library hours</h1>\n'],
]);

const enabled = () => typeof sessionStorage !== 'undefined' && sessionStorage.getItem(KEY) === 'on';

const index = (): string =>
  (typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem(INDEX_KEY)) ??
  PREVIEW_ARTIFACT_INDEX;

const project = (): Project =>
  projectSchema.parse({
    id: '00000000a1',
    profile_id: profile.id,
    repo_id: 301,
    name: 'Artifact notes',
    kind: 'chat',
    abbrev: 'ARTS',
    created_at: AT,
    updated_at: AT,
  });

const CHAT_ID = '00000000-0000-4000-8000-0000000a1a01';
let chatStatus: SessionStatus = 'waiting_input';

const chat = (): Session =>
  sessionSchema.parse({
    id: CHAT_ID,
    project_id: '00000000a1',
    account_id: null,
    worktree_path: FOLDER,
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    kind: 'agent',
    agent_type: 'claude-code',
    agent_session_ref: null,
    title: 'Plan the summer reading',
    status: chatStatus,
    skip_permissions: false,
    created_at: AT,
    updated_at: AT,
    last_activity_at: AT,
  });

/** The scenario's project, for the preview's project list. */
export function artifactProjects(): Project[] {
  return enabled() ? [project()] : [];
}

/** The scenario's chat, for `/api/sessions`. */
export function artifactSessions(): Session[] {
  return enabled() ? [chat(), ...started] : [];
}

/** The scenario's chat folder, for `/api/repos`. */
export function artifactRepos() {
  if (!enabled()) return [];
  return [
    repoWithOrphansSchema.parse({
      id: 301,
      path: FOLDER,
      default_base_branch: '',
      onboarding_notes: null,
      fetch_enabled: false,
      last_fetched_at: null,
      orphan_worktrees: [],
    }),
  ];
}

/** The scenario's project as a catalogue row. */
export function artifactCatalogue() {
  return artifactProjects().map((entry) => ({
    project: entry,
    repo_path: FOLDER,
    sessions: {
      total: 1,
      running: chatStatus === 'running' ? 1 : 0,
      waiting_input: chatStatus === 'waiting_input' ? 1 : 0,
      interrupted: 0,
    },
  }));
}

const fileReply = (path: string, content: string) =>
  Response.json({ path, content, binary: false, size: content.length, mtime_ms: 1 });

function folderFile(path: string): string | undefined {
  if (path === INDEX_PATH) return index();
  return COPIES.get(path);
}

function folderTree(path: string) {
  const names = [INDEX_PATH, ...COPIES.keys()];
  const prefix = path ? `${path}/` : '';
  const entries = new Map<string, { name: string; type: 'dir' | 'file'; size: number | null }>();
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    const rest = name.slice(prefix.length);
    const first = rest.split('/')[0]!;
    const dir = rest.includes('/');
    entries.set(first, { name: first, type: dir ? 'dir' : 'file', size: dir ? null : 1 });
  }
  return { path, entries: [...entries.values()].map((entry) => ({ ...entry, symlink: false })) };
}

const accounts = () =>
  ['work', 'personal'].map((label, at) =>
    accountSchema.parse({
      id: 901 + at,
      profile_id: profile.id,
      agent_type: 'claude-code',
      label,
      config_dir: `/preview/accounts/${label}`,
      skip_permissions_default: false,
      logged_in: true,
      created_at: AT,
    }),
  );

/** Chats the row actions started, kept for the page's life. */
const started: Session[] = [];
let loseNext = false;

/** A3's artifact chat route, answered with a new chat in the project. */
function startChat(body: unknown): Response {
  const request = artifactChatSchema.parse(body);
  const record = globalThis as { __previewArtifactChats?: unknown[] };
  (record.__previewArtifactChats ??= []).push(request);
  if (loseNext) {
    loseNext = false;
    return new Response('upstream went away', { status: 502 });
  }
  const verb = {
    publish: 'Publish',
    republish: 'Republish',
    update: 'Update',
    'save-live': 'Save live page',
  };
  const session = sessionSchema.parse({
    ...chat(),
    id: `00000000-0000-4000-8000-0000000a1b${String(started.length + 1).padStart(2, '0')}`,
    account_id: request.account_id,
    title: `${verb[request.mode]}: ${request.title}`,
    status: 'running',
  });
  started.push(session);
  return Response.json({ session }, { status: 201 });
}

/** The scenario's own routes, else null for the preview's. */
export function previewArtifactsAnswer(method: string, url: URL, body?: unknown): Response | null {
  if (!enabled()) return null;
  const route = url.pathname;
  if (route === '/api/projects/00000000a1/artifacts/chats' && method === 'POST')
    return startChat(body);
  if (method !== 'GET') return null;
  if (route === '/api/accounts') return Response.json(accounts());
  if (route === '/api/projects/00000000a1')
    return Response.json({ project: project(), sessions: [chat(), ...started] });
  const worktree = /^\/api\/worktrees\/([^/]+)\/(file|tree)$/.exec(route);
  if (!worktree) return null;
  const directory = url.searchParams.get('root');
  const ours =
    worktree[1] === CHAT_ID || (worktree[1] === UNTITLED_SESSION && directory === FOLDER);
  if (!ours) return null;
  const path = url.searchParams.get('path') ?? '';
  if (worktree[2] === 'tree') return Response.json(folderTree(path));
  if (path === INDEX_PATH) {
    const counter = globalThis as { __previewArtifactReads?: number };
    counter.__previewArtifactReads = (counter.__previewArtifactReads ?? 0) + 1;
  }
  const content = folderFile(path);
  if (content === undefined)
    return Response.json(
      { error: { code: 'not_found', message: `file not found: ${path}` } },
      { status: 404 },
    );
  return fileReply(path, content);
}

/** A browser check's hooks: rewrite the index, and end the chat's turn. */
const hooks = {
  /** The next artifact chat request answers as a lost reply. */
  loseNext(): void {
    loseNext = true;
  },
  write(text: string): void {
    sessionStorage.setItem(INDEX_KEY, text);
  },
  turnEnd(status: SessionStatus = 'waiting_input'): void {
    chatStatus = 'running';
    previewSocketSend({ t: 'status', session: CHAT_ID, status: 'running', last_activity_at: AT });
    chatStatus = status;
    previewSocketSend({ t: 'status', session: CHAT_ID, status, last_activity_at: AT });
  },
  /** The same turn end for a session of the sample project, which is not this one. */
  otherTurnEnd(status: SessionStatus = 'waiting_input'): void {
    const other = sampleSessions[0]!.id;
    previewSocketSend({ t: 'status', session: other, status: 'running', last_activity_at: AT });
    previewSocketSend({ t: 'status', session: other, status, last_activity_at: AT });
  },
};

// Only in the preview: this module is reached through the preview's requests.
(globalThis as { __previewArtifacts?: typeof hooks }).__previewArtifacts = hooks;
