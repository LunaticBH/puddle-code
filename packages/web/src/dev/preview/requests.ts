import {
  chatSession,
  config,
  files,
  originalFiles,
  modifiedTimes,
  profile,
  project,
  repo,
  settings,
  sessions,
  state,
  tree,
  version,
} from './data';
import { previewCollection } from './collections';
import { previewConversation, previewTranscriptReply } from './chat';
import { patchProjectRequestSchema } from '@puddle/shared';
import { previewShutdown, shutdownProfiles, shutdownSessions } from './shutdown';
import { pastChats } from './past-chats';
import { peerSessions, peerVersion, previewPeersAnswer } from './peers';
import { previewContinueAnswer, previewContinueVersion } from './history-continue';
import { chatLinksAnswer } from './chat-links';
import { previewMemoryAnswer, previewMemoryVersion } from './project-memory';
import {
  artifactCatalogue,
  artifactProjects,
  artifactRepos,
  artifactSessions,
  previewArtifactsAnswer,
} from './artifacts';
import {
  continuedChatCatalogue,
  continuedChatProjects,
  continuedChatRepos,
  continuedChatSessions,
  previewContinuedChatAnswer,
  previewContinuedChatVersion,
} from './continued-chat';
import {
  previewConversationAgents,
  previewConversationAnswer,
  previewConversationVersion,
} from './conversation';
import {
  chatRevealSessions,
  chatRevealTranscript,
  keepChatRevealState,
  restoreChatRevealState,
} from './chat-reveal';

const json = (value: unknown) => Response.json(value);
const unavailable = () =>
  Response.json(
    {
      error: {
        code: 'preview_unavailable',
        message: 'This action needs a daemon and is unavailable in the UI preview.',
      },
    },
    { status: 501 },
  );

/** All preview requests end here. Unimplemented actions never reach a host. */
export async function previewRequest(
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  // Counted for browser checks that prove a window makes no requests, such as a stopped one.
  // On the global object, which is the window in a browser: unit tests run without one.
  const counter = globalThis as unknown as {
    __previewRequests?: number;
    __previewRequestLog?: string[];
    __previewHold?: Record<string, Promise<unknown> | undefined>;
  };
  counter.__previewRequests = (counter.__previewRequests ?? 0) + 1;
  const url = new URL(path, 'http://preview');
  const route = url.pathname;
  // The last requests by method and path, so a check can name what a request was for.
  const log = (counter.__previewRequestLog ??= []);
  log.push(`${method} ${route}`);
  if (log.length > 500) log.splice(0, log.length - 500);
  // A browser check can hold a path's answer, to prove a dialogue shows before its read ends.
  const hold = counter.__previewHold?.[route];
  if (hold) await hold;
  const patch = typeof body === 'object' && body !== null ? body : {};
  const shutdown = await previewShutdown(method, url, body);
  if (shutdown) return shutdown;
  const peers = previewPeersAnswer(method, url, body);
  if (peers) return peers;
  const collection = previewCollection(method, route, patch);
  if (collection) return collection;
  const links = await chatLinksAnswer(method, url);
  if (links) return links;
  const conversation = await previewConversationAnswer(method, url);
  if (conversation) return conversation;
  const continuedChat = await previewContinuedChatAnswer(method, url);
  if (continuedChat) return continuedChat;
  const continued = previewContinueAnswer(method, url, body);
  if (continued) return continued;
  const archive = pastChats.answer(method, url, body);
  if (archive) return archive;
  const memory = await previewMemoryAnswer(method, url, body);
  if (memory) return memory;
  const artifacts = previewArtifactsAnswer(method, url, body);
  if (artifacts) return artifacts;
  if (route === `/api/projects/${project.id}` && method === 'PATCH') {
    Object.assign(project, patchProjectRequestSchema.parse(patch));
    return json(project);
  }
  if (route === `/api/profiles/${profile.id}` && method === 'PATCH') {
    Object.assign(profile, patch);
    return json(profile);
  }
  // The profile holds synthetic conversations, so a plain deletion is refused as a
  // fork 87 host refuses it. The confirmed deletion answers as a host whose removal left
  // files behind (X3), so the dialog's last state can be seen. The preview keeps its profile.
  if (route === `/api/profiles/${profile.id}` && method === 'DELETE') {
    if (url.searchParams.get('history') === 'delete') return json({ files_left: true });
    const counts = { conversations: 12, archived_chats: 348 };
    return Response.json(
      {
        error: {
          code: 'profile_has_history',
          message:
            'This profile holds 12 agent conversations and 348 archived Claude app chats. ' +
            'Deleting it deletes them. Confirming this needs a newer Puddle.',
          details: counts,
        },
      },
      { status: 409 },
    );
  }
  if (route === `/api/profiles/${profile.id}/settings` && ['GET', 'PATCH'].includes(method)) {
    if (method === 'PATCH') Object.assign(settings, patch);
    return json(settings);
  }
  // The history skill report (fork 94). The preview lists no accounts, so no account line is true.
  if (route === `/api/profiles/${profile.id}/history-skill` && method === 'GET')
    return json({
      enabled: settings.historySkill === true,
      shared: 'off',
      accounts: [],
      accounts_cut: false,
    });
  if (route === `/api/profiles/${profile.id}/state` && ['GET', 'PUT'].includes(method)) {
    restoreChatRevealState(state);
    if (method === 'PUT') {
      Object.assign(state, patch);
      keepChatRevealState(state);
    }
    return json(state);
  }
  if (route === '/api/config' && ['GET', 'PATCH'].includes(method)) {
    if (method === 'PATCH') Object.assign(config, patch);
    return json(config);
  }
  if (/^\/api\/worktrees\/[^/]+\/file$/.test(route)) {
    const name = url.searchParams.get('path') ?? '';
    if (
      method === 'PUT' &&
      'content' in patch &&
      typeof patch.content === 'string' &&
      files.has(name)
    ) {
      files.set(name, patch.content);
      modifiedTimes.set(name, (modifiedTimes.get(name) ?? 0) + 1);
    } else if (method !== 'GET') return unavailable();
    const content = files.get(name);
    if (content === undefined)
      return Response.json(
        { error: { code: 'not_found', message: 'No such sample file' } },
        { status: 404 },
      );
    return json({
      path: name,
      content,
      binary: false,
      size: content.length,
      mtime_ms: modifiedTimes.get(name),
    });
  }
  if (method !== 'GET') return unavailable();
  const transcript = /^\/api\/sessions\/([^/]+)\/transcript$/.exec(route);
  if (transcript) {
    const revealed = await chatRevealTranscript(transcript[1]!, url.searchParams);
    if (revealed) return revealed;
    if (transcript[1] === chatSession.id)
      return previewTranscriptReply(previewConversation, url.searchParams);
    return Response.json(
      { error: { code: 'transcript_unsupported', message: 'No sample transcript' } },
      { status: 404 },
    );
  }
  switch (route) {
    case '/frontend/local-sync':
      return new Response(null, { status: 404 });
    case '/api/release-notes':
      return json({ releases: [] });
    case '/api/profiles':
      return json([profile, ...shutdownProfiles()]);
    case '/api/projects':
      return json([project, ...continuedChatProjects(), ...artifactProjects()]);
    case '/api/projects/catalogue':
      return json({
        projects: [
          {
            project,
            repo_path: repo.path,
            sessions: {
              total: sessions.filter((s) => s.status !== 'archived').length,
              running: sessions.filter((s) => s.status === 'running').length,
              waiting_input: sessions.filter((s) => s.status === 'waiting_input').length,
              interrupted: sessions.filter((s) => s.status === 'interrupted').length,
            },
          },
          ...continuedChatCatalogue(),
          ...artifactCatalogue(),
        ],
        project_order: { [profile.id]: settings.projectOrder ?? [] },
      });
    case `/api/projects/${project.id}`:
      return json({
        project,
        sessions: [
          ...sessions,
          ...shutdownSessions().filter((s) => s.project_id === project.id),
          ...chatRevealSessions(),
          ...peerSessions(),
        ],
      });
    case '/api/repos':
      return json([repo, ...continuedChatRepos(), ...artifactRepos()]);
    case '/api/version':
      return (
        peerVersion(version) ??
        previewMemoryVersion() ??
        previewContinuedChatVersion() ??
        previewContinueVersion() ??
        previewConversationVersion() ??
        json(version)
      );
    case '/api/host':
      return json({
        username: 'preview',
        hostname: 'UI preview · sample data',
        displayName: config.displayName,
        home: '/preview',
      });
    case '/api/sessions': {
      const scope = url.searchParams.get('project');
      return json(
        [
          ...sessions,
          ...shutdownSessions(),
          ...chatRevealSessions(),
          ...peerSessions(),
          ...continuedChatSessions(),
          ...artifactSessions(),
        ].filter((s) => !scope || s.project_id === scope),
      );
    }
    case '/api/agents':
      return previewConversationAgents() ?? json([]);
    case '/api/accounts':
    case '/api/scratchpad':
    case '/api/layouts':
      return json([]);
    case '/api/compilation/capabilities':
      return json({ providers: [] });
    case '/api/notebooks/kernels':
      return json({ kernels: [] });
    case '/api/repos/1/branches':
      return json({ branches: [{ name: 'main', is_session: false, session_title: null }] });
    case '/api/repos/1/worktrees':
      return json({
        worktrees: [{ path: repo.path, branch: 'main', is_primary: true }],
        orphan_branches: [],
      });
  }
  if (/^\/api\/worktrees\/[^/]+\//.test(route)) {
    const name = url.searchParams.get('path') ?? '';
    if (route.endsWith('/tree')) return json(tree(name));
    if (route.endsWith('/preview-asset') && name === 'examples/preview.pdf')
      return json({ mime: 'application/pdf', data: btoa(files.get(name)!) });
    if (route.endsWith('/search')) {
      const query = url.searchParams.get('q') ?? '';
      const normalise = (text: string) =>
        url.searchParams.get('case') === 'true' ? text : text.toLowerCase();
      const matches = (text: string) => normalise(text).includes(normalise(query));
      const searchable = [...files].filter(
        ([path]) => !path.endsWith('.pdf') && !path.startsWith('node_modules/'),
      );
      return json({
        query,
        files: searchable.filter(([path]) => matches(path)).map(([path]) => path),
        content: searchable.flatMap(([path, text]) => {
          const found = text
            .split('\n')
            .flatMap((line, index) => (matches(line) ? [{ line: index + 1, text: line }] : []));
          return found.length ? [{ path, matches: found }] : [];
        }),
        truncated: false,
      });
    }
    if (route.endsWith('/git-repositories'))
      return json({
        repositories: [
          {
            root: repo.path,
            relative_path: '.',
            name: 'puddle',
            owning: true,
            submodule: false,
            initialised: true,
            head: '0000000000000000000000000000000000000000',
            branch: 'main',
            detached: false,
            upstream: null,
            ahead: 0,
            behind: 0,
            has_remote: false,
            staged: [],
            unstaged: [{ path: 'packages/web/src/App.tsx', status: 'modified', old_path: null }],
            conflicts: [],
          },
        ],
        entries: [{ path: 'packages/web/src/App.tsx', status: 'modified' }],
      });
    if (route.endsWith('/diff'))
      return json({
        against: 'HEAD',
        base_ref: 'main',
        entries: [{ path: 'packages/web/src/App.tsx', status: 'modified', old_path: null }],
      });
    if (route.endsWith('/file-at') || route.endsWith('/index-file'))
      return json({
        path: name,
        content: originalFiles.get(name) ?? null,
        binary: false,
        exists: originalFiles.has(name),
      });

    if (route.endsWith('/git-status'))
      return json({
        entries: [
          { path: 'node_modules/', status: 'ignored' },
          { path: 'packages/web/src/App.tsx', status: 'modified' },
        ],
      });
    if (route.endsWith('/git-original'))
      return json({
        path: name,
        repository: repo.path,
        repository_path: name,
        head: null,
        content: originalFiles.get(name) ?? null,
        binary: false,
        exists: files.has(name),
        tracked: true,
        ignored: false,
      });
    if (route.endsWith('/log')) return json({ commits: [], has_more: false });
  }
  console.debug('Preview has no fixture:', method, route);
  return unavailable();
}
