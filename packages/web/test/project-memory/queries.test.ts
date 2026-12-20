import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectMemoryList } from '@puddle/shared';

/** The memory list's query (memory and history M18b): one read per opening, no retry. */

const listed = vi.fn<(projectId: string, signal?: AbortSignal) => Promise<ProjectMemoryList>>();
vi.mock('../../src/features/project-memory/requests', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listProjectMemory: (projectId: string, signal?: AbortSignal) => listed(projectId, signal),
}));

const { patchListedFile, projectMemoryKey, projectMemoryQuery } =
  await import('../../src/features/project-memory/queries');

const PROJECT = '00000000c2';
const list: ProjectMemoryList = {
  project_id: PROJECT,
  shared_config: true,
  agents: [
    {
      agent_type: 'claude-code',
      state: 'found',
      reason: null,
      refused: 0,
      places: [
        {
          id: 'previewsharedplace0001',
          kind: 'shared',
          account_id: null,
          path: '/preview/shared',
          named_by_puddle: true,
          busy: false,
          files: [
            { name: 'MEMORY.md', size: 10, mtime_ms: 1 },
            { name: 'other.md', size: 20, mtime_ms: 2 },
          ],
          not_shown: [],
          not_shown_more: 0,
          cut: false,
        },
        {
          id: 'previewstoreplace00002',
          kind: 'store',
          account_id: null,
          path: '/preview/store',
          named_by_puddle: false,
          busy: false,
          files: [{ name: 'MEMORY.md', size: 30, mtime_ms: 3 }],
          not_shown: [],
          not_shown_more: 0,
          cut: false,
        },
      ],
    },
  ],
};

afterEach(() => listed.mockReset());

describe('project memory query', () => {
  it('keys the list by project', () => {
    expect(projectMemoryKey(PROJECT)).toEqual(['project-memory', PROJECT]);
  });

  it('reads once per enabling, never retries, and reads nothing on focus or reconnect', async () => {
    const options = projectMemoryQuery(PROJECT, true);
    expect(options).toMatchObject({
      retry: false,
      staleTime: 0,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    });
    expect(options).not.toHaveProperty('refetchInterval');
    expect(projectMemoryQuery(PROJECT, false).enabled).toBe(false);

    const client = new QueryClient({ defaultOptions: { queries: { retry: 3 } } });
    listed.mockRejectedValue(new TypeError('Failed to fetch'));
    const observer = new QueryObserver(client, projectMemoryQuery(PROJECT, true));
    const stop = observer.subscribe(() => {});
    await vi.waitFor(() => expect(observer.getCurrentResult().status).toBe('error'));
    // A failure is not asked again by itself, even with a client default of three retries.
    expect(listed).toHaveBeenCalledTimes(1);
    expect(listed.mock.calls[0]![0]).toBe(PROJECT);
    expect(listed.mock.calls[0]![1]).toBeInstanceOf(AbortSignal);
    stop();
  });

  it('reads again when enabled again, and not while disabled', async () => {
    const client = new QueryClient();
    listed.mockResolvedValue(list);
    const observer = new QueryObserver(client, projectMemoryQuery(PROJECT, true));
    const stop = observer.subscribe(() => {});
    await vi.waitFor(() => expect(observer.getCurrentResult().status).toBe('success'));
    observer.setOptions(projectMemoryQuery(PROJECT, false));
    expect(listed).toHaveBeenCalledTimes(1);
    observer.setOptions(projectMemoryQuery(PROJECT, true));
    await vi.waitFor(() => expect(listed).toHaveBeenCalledTimes(2));
    stop();
  });

  it('patches one listed file with a save reply, and nothing else', () => {
    const client = new QueryClient();
    client.setQueryData(projectMemoryKey(PROJECT), list);
    patchListedFile(client, PROJECT, 'previewsharedplace0001', 'MEMORY.md', {
      size: 99,
      mtime_ms: 1234,
      sha256: 'a'.repeat(64),
    });
    const patched = client.getQueryData<ProjectMemoryList>(projectMemoryKey(PROJECT))!;
    const [shared, store] = patched.agents[0]!.places;
    expect(shared!.files[0]).toEqual({ name: 'MEMORY.md', size: 99, mtime_ms: 1234 });
    expect(shared!.files[1]).toBe(list.agents[0]!.places[0]!.files[1]);
    expect(store).toBe(list.agents[0]!.places[1]);
    expect(listed).not.toHaveBeenCalled();
  });

  it('leaves an absent list absent', () => {
    const client = new QueryClient();
    patchListedFile(client, PROJECT, 'previewsharedplace0001', 'MEMORY.md', {
      size: 1,
      mtime_ms: 1,
      sha256: 'b'.repeat(64),
    });
    expect(client.getQueryData(projectMemoryKey(PROJECT))).toBeUndefined();
  });
});
