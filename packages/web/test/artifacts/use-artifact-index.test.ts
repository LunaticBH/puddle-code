/**
 * The Artifacts navigator mode (artifacts and schedules A2, roadmap 3.1, D2, D23 and D26).
 *
 * This repository has no DOM library and no React test renderer (see
 * `test/workspace/ui-state.test.ts`), so the hooks themselves are not mounted.
 * Every decision they make is a function or a query options object exported
 * beside them, and these tests drive those through a real QueryClient with its
 * observers, the way `test/project-memory/queries.test.ts` does. The file is
 * `.test.ts`, not `.test.tsx`, because the web project includes only
 * `test/**\/*.test.ts`.
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MutationObserver, QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  UNTITLED_SESSION,
  uiStateSnapshotSchema,
  type FileResponse,
  type TreeResponse,
} from '@puddle/shared';

const api = vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>();
vi.mock('../../src/lib/transport/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  api: (method: string, path: string, body?: unknown) => api(method, path, body),
}));

const { ApiError } = await import('../../src/lib/transport/api');
const {
  artifactIndexQuery,
  artifactIndexTarget,
  artifactsOffered,
  cachedRootTree,
  turnEndRefresher,
} = await import('../../src/features/artifacts/use-artifact-index');
const { artifactsChosen, chooseNavigator, forgetArtifactsChoices } =
  await import('../../src/features/artifacts/artifacts-choice');
const { saveWorktreeFileMutation } = await import('../../src/lib/queries/worktree-queries');

const FOLDER = '/preview/puddle-chats/reading-list';
const SESSION = '00000000-0000-4000-8000-000000000210';
const OTHER = '00000000-0000-4000-8000-000000000999';
const INDEX =
  '# Artifacts\n\n| Title | Local file | Link | Publishing account |\n| --- | --- | --- | --- |\n| Plan | artifacts/plan.html | https://claude.ai/code/artifact/0b5c2a8e-1f2d-4c3b-9a8e-7d6c5b4a3f21 | work |\n';

const file = (content: string): FileResponse => ({
  path: 'artifacts/INDEX.md',
  content,
  binary: false,
  size: content.length,
  mtime_ms: 1,
});
const tree = (entries: TreeResponse['entries']): TreeResponse => ({ path: '', entries });
const dir = (name: string) => ({ name, type: 'dir' as const, size: null, symlink: false });

const chatTarget = () =>
  artifactIndexTarget({
    chatProject: true,
    projectDirectory: FOLDER,
    session: { id: SESSION, worktree_path: FOLDER },
    root: undefined,
  })!;

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: 3 } } });
}

afterEach(() => {
  api.mockReset();
  vi.useRealTimers();
  forgetArtifactsChoices();
});

describe('the Artifacts mode appears without a request', () => {
  it('is offered for a chat project whatever its tree holds', () => {
    expect(artifactsOffered({ chatProject: true, rootTree: undefined })).toBe(true);
    expect(artifactsOffered({ chatProject: false, rootTree: undefined })).toBe(false);
  });

  it('is offered for a cached root tree holding an artifacts directory, read from the cache only', async () => {
    const qc = client();
    const offered = (sid: string, root?: string) => {
      const observer = new QueryObserver(qc, cachedRootTree(sid, root));
      const stop = observer.subscribe(() => {});
      const rootTree = observer.getCurrentResult().data;
      stop();
      return artifactsOffered({ chatProject: false, rootTree });
    };
    expect(offered(SESSION)).toBe(false);
    qc.setQueryData(['wt-tree', SESSION, ''], tree([dir('src'), dir('artifacts')]));
    expect(offered(SESSION)).toBe(true);
    // A directory target's tree carries its root in the key, as useWorktreeTree keys it.
    qc.setQueryData(['wt-tree', UNTITLED_SESSION, '', FOLDER], tree([dir('artifacts')]));
    expect(offered(UNTITLED_SESSION, FOLDER)).toBe(true);
    qc.setQueryData(
      ['wt-tree', OTHER, ''],
      tree([{ name: 'artifacts', type: 'file', size: 3, symlink: false }, dir('docs')]),
    );
    expect(offered(OTHER)).toBe(false);
    await Promise.resolve();
    expect(api).not.toHaveBeenCalled();
  });

  it('reads the chat project folder through the directory target, other projects through the session', () => {
    expect(chatTarget()).toEqual({ sid: UNTITLED_SESSION, root: FOLDER, directory: FOLDER });
    expect(
      artifactIndexTarget({
        chatProject: false,
        projectDirectory: FOLDER,
        session: { id: SESSION, worktree_path: '/repo/wt' },
        root: undefined,
      }),
    ).toEqual({ sid: SESSION, root: undefined, directory: '/repo/wt' });
    expect(
      artifactIndexTarget({
        chatProject: false,
        projectDirectory: null,
        session: null,
        root: undefined,
      }),
    ).toBeNull();
  });
});

describe('the Artifacts choice is not saved in sidebar_mode', () => {
  it('keeps files in the snapshot while Artifacts shows and round-trips through the schema', () => {
    const key = 'profile:project';
    const saved = uiStateSnapshotSchema.parse({ sidebar_mode: 'search' });
    const patch = chooseNavigator(key, 'artifacts', saved.sidebar_mode);
    expect(patch).toEqual({ sidebar_mode: 'files' });
    expect(artifactsChosen(key)).toBe(true);
    const next = uiStateSnapshotSchema.parse(JSON.parse(JSON.stringify({ ...saved, ...patch })));
    expect(next.sidebar_mode).toBe('files');
    // Already files: nothing to save.
    expect(chooseNavigator(key, 'artifacts', 'files')).toBeNull();
    // Remembered per project.
    expect(artifactsChosen('profile:another')).toBe(false);
    // Another mode leaves Artifacts and is saved as before.
    expect(chooseNavigator(key, 'changes', 'files')).toEqual({ sidebar_mode: 'changes' });
    expect(artifactsChosen(key)).toBe(false);
  });
});

describe('the index read', () => {
  it('reads once on mount, through the file route with the directory target', async () => {
    api.mockResolvedValue(file(INDEX));
    const qc = client();
    const observer = new QueryObserver(qc, artifactIndexQuery(chatTarget()));
    const stop = observer.subscribe(() => {});
    await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
    expect(api).toHaveBeenCalledTimes(1);
    expect(api.mock.calls[0]![1]).toBe(
      `/api/worktrees/${UNTITLED_SESSION}/file?path=artifacts%2FINDEX.md&root=${encodeURIComponent(FOLDER)}`,
    );
    const data = observer.getCurrentResult().data!;
    expect(data.state).toBe('read');
    if (data.state === 'read') expect(data.index.artifacts[0]!.current.title).toBe('Plan');
    stop();
  });

  it('reads a missing file as no index and never retries', async () => {
    api.mockRejectedValue(new ApiError(404, 'not_found', 'file not found: artifacts/INDEX.md'));
    const qc = client();
    const observer = new QueryObserver(qc, artifactIndexQuery(chatTarget()));
    const stop = observer.subscribe(() => {});
    await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
    expect(observer.getCurrentResult().data).toEqual({ state: 'missing' });
    expect(api).toHaveBeenCalledTimes(1);
    stop();
    api.mockReset();
    api.mockRejectedValue(new ApiError(413, 'file_too_large', 'too large'));
    const failing = new QueryObserver(client(), artifactIndexQuery(chatTarget()));
    const stopFailing = failing.subscribe(() => {});
    await vi.waitFor(() => expect(failing.getCurrentResult().isError).toBe(true));
    expect(failing.getCurrentResult().error?.message).toBe('too large');
    expect(api).toHaveBeenCalledTimes(1);
    stopFailing();
  });

  it('reads nothing more over 60 seconds without an event', async () => {
    vi.useFakeTimers();
    api.mockResolvedValue(file(INDEX));
    const qc = client();
    const options = artifactIndexQuery(chatTarget());
    expect(options).not.toHaveProperty('refetchInterval');
    const observer = new QueryObserver(qc, options);
    const stop = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api).toHaveBeenCalledTimes(1);
    stop();
  });
});

describe('the turn-end refresh', () => {
  async function mounted() {
    api.mockResolvedValue(file(INDEX));
    const qc = client();
    const target = chatTarget();
    const observer = new QueryObserver(qc, artifactIndexQuery(target));
    const stop = observer.subscribe(() => {});
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(observer.getCurrentResult().isFetching).toBe(false));
    const listener = turnEndRefresher(qc, target, (id) => id === SESSION);
    return { qc, stop, listener };
  }
  const event = (session: string, status: string) =>
    ({ session, status, last_activity_at: null }) as Parameters<
      ReturnType<typeof turnEndRefresher>
    >[0];

  it.each(['waiting_input', 'exited', 'interrupted'])(
    'refetches once when a project session reaches %s',
    async (status) => {
      const { qc, stop, listener } = await mounted();
      listener(event(SESSION, 'running'));
      await Promise.resolve();
      expect(api).toHaveBeenCalledTimes(1);
      listener(event(SESSION, status));
      await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(2));
      // Let the refetch settle first: a repeat sent while it still runs would
      // join it (`cancelRefetch: false`) and could never show a third read.
      await vi.waitFor(() => expect(qc.isFetching()).toBe(0));
      // The same status again is not a new turn end.
      listener(event(SESSION, status));
      await new Promise((done) => setTimeout(done, 10));
      expect(api).toHaveBeenCalledTimes(2);
      stop();
    },
  );

  it('does not refetch for a session of another project', async () => {
    const { stop, listener } = await mounted();
    listener(event(OTHER, 'waiting_input'));
    listener(event(OTHER, 'exited'));
    await new Promise((done) => setTimeout(done, 10));
    expect(api).toHaveBeenCalledTimes(1);
    stop();
  });
});

describe('an editor save', () => {
  it('invalidates the index after INDEX.md is saved, and not after another file', async () => {
    api.mockImplementation(async (method) => (method === 'PUT' ? { mtime_ms: 2 } : file(INDEX)));
    const qc = client();
    const observer = new QueryObserver(qc, artifactIndexQuery(chatTarget()));
    const stop = observer.subscribe(() => {});
    await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
    const reads = () => api.mock.calls.filter(([method]) => method === 'GET').length;
    expect(reads()).toBe(1);

    const save = new MutationObserver(qc, saveWorktreeFileMutation(qc, UNTITLED_SESSION, FOLDER));
    await save.mutate({ path: 'notes.md', content: 'x' });
    await new Promise((done) => setTimeout(done, 10));
    expect(reads()).toBe(1);
    await save.mutate({ path: 'artifacts/INDEX.md', content: INDEX });
    await vi.waitFor(() => expect(reads()).toBe(2));
    // A session tab of the same folder saves under its own id and no root.
    await new MutationObserver(qc, saveWorktreeFileMutation(qc, SESSION)).mutate({
      path: 'artifacts/INDEX.md',
      content: INDEX,
    });
    await vi.waitFor(() => expect(reads()).toBe(3));
    stop();
  });
});

describe('the phone', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const mode =
    /\/features\/artifacts\/(?:ArtifactsNavigator|use-artifact-index|artifacts-choice)\./;
  /** Every source module a module reaches through relative imports. */
  function reach(start: string): string[] {
    const seen = new Set<string>();
    const queue = [start];
    while (queue.length > 0) {
      const at = queue.pop()!;
      if (seen.has(at)) continue;
      seen.add(at);
      const source = readFileSync(at, 'utf8');
      for (const [, spec] of source.matchAll(/(?:from|import)\s*\(?\s*'(\.{1,2}\/[^']+)'/g)) {
        const base = resolve(dirname(at), spec!.replace(/\.js$/, ''));
        const found = ['.tsx', '.ts', '/index.ts', '/index.tsx', '']
          .map((suffix) => base + suffix)
          .find((candidate) => existsSync(candidate) && !candidate.endsWith('/'));
        if (found && /\.tsx?$/.test(found)) queue.push(found);
      }
    }
    return [...seen].map((path) => path.replace(/\\/g, '/'));
  }

  it('the desktop workspace reaches the mode, so the walk can see it', () => {
    const reached = reach(resolve(here, '../../src/features/workspace/Workspace.tsx'));
    expect(reached.some((path) => mode.test(path))).toBe(true);
  });

  it('PhoneWorkspace never reaches the Artifacts mode', () => {
    const reached = reach(resolve(here, '../../src/features/mobile/PhoneWorkspace.tsx'));
    expect(reached.length).toBeGreaterThan(10);
    // The save path reaches `index-key.ts` to invalidate the read. The mode itself is never reached.
    expect(reached.some((path) => mode.test(path))).toBe(false);
    expect(reached.some((path) => path.endsWith('/NavigatorSidebar.tsx'))).toBe(false);
  });
});
