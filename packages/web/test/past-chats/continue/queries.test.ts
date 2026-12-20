import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryContinuePreflight } from '@puddle/shared';

const api = vi.fn();
vi.mock('../../../src/lib/transport/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  api: (...args: unknown[]) => api(...args),
}));

const {
  cancelContinue,
  continuePreflightBase,
  continuePreflightKey,
  continuePreflightQuery,
  continuedReadLatch,
  dropContinuePreflights,
  fetchProjectContinued,
  projectContinuedKey,
  projectContinuedQuery,
  readContinues,
  startContinue,
} = await import('../../../src/features/past-chats/continue/queries');
const { ApiError } = await import('../../../src/lib/transport/api');
const { continuedProjectId } = await import('../../../src/features/past-chats/continue/empty-chat');

const PROFILE = 'aaaaaaaaaa';
const UUID = '00000000-0000-4000-8000-00000000000a';

const preflight: HistoryContinuePreflight = {
  uuid: UUID,
  account_id: 1,
  import_account_id: { state: 'known', id: 1 },
  artifacts: {
    state: 'known',
    counts: {
      to_pull: { app_artifact: 1, claude_code_artifact: 0, other: 0 },
      recovered: 0,
      held: 0,
      too_large: 0,
      missing: 0,
    },
  },
  cost: { state: 'known', parts: 3, tokens: 1200, complete: true },
  folder_trust: { state: 'trusted' },
  edit_paths: ['HANDOFF.md'],
  launch: { state: 'ok' },
  room: { state: 'ok', required_bytes: 100, room_bytes: 1000 },
  continued: { state: 'known', projects: [], cut: false },
  running: false,
  import_running: false,
};

const signal = new AbortController().signal;

beforeEach(() => {
  api.mockReset();
});

describe('the preflight query (D7)', () => {
  it('never retries and never reads again on a return or a reconnect', () => {
    const options = continuePreflightQuery(PROFILE, UUID, 1);
    expect(options).toMatchObject({
      retry: false,
      staleTime: 0,
      gcTime: 0,
      refetchOnMount: 'always',
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      enabled: true,
    });
    expect(options.queryKey).toEqual(['history-continue-preflight', PROFILE, UUID, 1]);
    expect(continuePreflightQuery(PROFILE, UUID, null).enabled).toBe(false);
    expect(continuePreflightKey(PROFILE, UUID, 2)).toEqual([
      'history-continue-preflight',
      PROFILE,
      UUID,
      2,
    ]);
  });

  it('reads the chosen account and parses the reply with the shared schema', async () => {
    api.mockResolvedValue(preflight);
    const reply = await continuePreflightQuery(PROFILE, UUID, 1).queryFn({ signal });
    expect(reply).toEqual(preflight);
    expect(api).toHaveBeenCalledWith(
      'GET',
      `/api/profiles/${PROFILE}/history/archive/${UUID}/continue/preflight?account_id=1`,
      undefined,
      signal,
    );
  });

  it('refuses a reply with an unknown key', async () => {
    api.mockResolvedValue({ ...preflight, more: true });
    await expect(continuePreflightQuery(PROFILE, UUID, 1).queryFn({ signal })).rejects.toThrow();
  });
});

describe('dropping a done chat preflights (D10)', () => {
  it('keeps the open dialog preflight, so E5 reads it once and nothing else does', async () => {
    const client = new QueryClient();
    const OTHER = '00000000-0000-4000-8000-00000000000b';
    api.mockResolvedValue(preflight);
    // The mounted dialog body observes its chosen account, as useQuery does.
    const options = continuePreflightQuery(PROFILE, UUID, 1);
    const observer = new QueryObserver(client, options);
    const stop = observer.subscribe(() => {});
    await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
    expect(api).toHaveBeenCalledTimes(1);
    client.setQueryData(continuePreflightKey(PROFILE, UUID, 2), preflight);
    client.setQueryData(continuePreflightKey(PROFILE, OTHER, 1), preflight);

    dropContinuePreflights(client, continuePreflightBase(PROFILE, UUID));
    // The next render sets the same options again, as useBaseQuery's effect does.
    observer.setOptions(options);
    await Promise.resolve();

    const cached = (uuid: string, account: number) =>
      client.getQueryCache().find({ queryKey: continuePreflightKey(PROFILE, uuid, account) });
    expect(cached(UUID, 1)).toBeDefined();
    expect(cached(UUID, 2)).toBeUndefined();
    expect(cached(OTHER, 1)).toBeDefined();
    expect(api).toHaveBeenCalledTimes(1);
    stop();
    client.clear();
  });
});

describe('the operation requests', () => {
  it('starts with the name and account only, and parses the 202', async () => {
    api.mockResolvedValue({ bad: true });
    await expect(startContinue(PROFILE, UUID, { name: 'n', account_id: 1 })).rejects.toThrow();
    expect(api).toHaveBeenCalledWith(
      'POST',
      `/api/profiles/${PROFILE}/history/archive/${UUID}/continue`,
      { name: 'n', account_id: 1 },
    );
  });

  it('reads the profile continues with the shared schema', async () => {
    api.mockResolvedValue({ running: null, last: null });
    await expect(readContinues(PROFILE)).resolves.toEqual({ running: null, last: null });
    api.mockResolvedValue({ running: null, last: null, more: 1 });
    await expect(readContinues(PROFILE)).rejects.toThrow();
  });

  it('cancels by id', async () => {
    api.mockResolvedValue(undefined);
    await cancelContinue(PROFILE, 'a100000000000001');
    expect(api).toHaveBeenCalledWith(
      'DELETE',
      `/api/profiles/${PROFILE}/history/continues/a100000000000001`,
    );
  });
});

describe('the continued read (M17b)', () => {
  const ID = '00000000d1';
  const whole = { continued: { uuid: UUID, built_at: '2026-12-19T10:00:00.000Z' } };

  it('reads the project route and parses both shapes', async () => {
    api.mockResolvedValue(whole);
    await expect(fetchProjectContinued(ID, signal)).resolves.toEqual(whole);
    expect(api).toHaveBeenCalledWith('GET', `/api/projects/${ID}/continued`, undefined, signal);
    api.mockResolvedValue({ continued: null });
    await expect(fetchProjectContinued(ID)).resolves.toEqual({ continued: null });
  });

  it('refuses a malformed body', async () => {
    for (const body of [{}, { continued: { uuid: UUID } }, { continued: null, more: 1 }, null]) {
      api.mockResolvedValue(body);
      await expect(fetchProjectContinued(ID)).rejects.toThrow();
    }
  });

  it('is kept, never retried and never read again on a return or a reconnect', () => {
    const options = projectContinuedQuery(ID);
    expect(options).toMatchObject({
      staleTime: Infinity,
      gcTime: Infinity,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    });
    expect(options.queryKey).toEqual(['history-continued', ID]);
    expect(projectContinuedKey(ID)).toEqual(['history-continued', ID]);
  });

  it('asks once for two observers, and nothing on focus, reconnect or a refusal', async () => {
    const { focusManager, onlineManager } = await import('@tanstack/react-query');
    const client = new QueryClient();
    client.mount();
    api.mockResolvedValue(whole);
    const first = new QueryObserver(client, projectContinuedQuery(ID));
    const second = new QueryObserver(client, projectContinuedQuery(ID));
    const stops = [first.subscribe(() => {}), second.subscribe(() => {})];
    await vi.waitFor(() => expect(first.getCurrentResult().isSuccess).toBe(true));
    expect(second.getCurrentResult().data).toEqual(whole);
    expect(api).toHaveBeenCalledTimes(1);

    focusManager.setFocused(false);
    focusManager.setFocused(true);
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api).toHaveBeenCalledTimes(1);
    focusManager.setFocused(undefined);

    const OTHER = '00000000d5';
    api.mockRejectedValue(new ApiError(503, 'history_unavailable', 'Busy'));
    const refused = new QueryObserver(client, projectContinuedQuery(OTHER));
    stops.push(refused.subscribe(() => {}));
    await vi.waitFor(() => expect(refused.getCurrentResult().isError).toBe(true));
    expect(api).toHaveBeenCalledTimes(2);
    expect(api).toHaveBeenLastCalledWith(
      'GET',
      `/api/projects/${OTHER}/continued`,
      undefined,
      expect.anything(),
    );
    for (const stop of stops) stop();
    client.unmount();
    client.clear();
  });

  it('sends nothing when disabled or for an id of another shape', async () => {
    const client = new QueryClient();
    client.mount();
    const off = new QueryObserver(client, { ...projectContinuedQuery(ID), enabled: false });
    const bad = '../0000000';
    expect(continuedProjectId(bad)).toBe(false);
    // The options refuse the id themselves, so no caller can put it in a path.
    expect(projectContinuedQuery(bad).enabled).toBe(false);
    expect(projectContinuedQuery(ID).enabled).toBe(true);
    const malformed = new QueryObserver(client, projectContinuedQuery(bad));
    const stops = [off.subscribe(() => {}), malformed.subscribe(() => {})];
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api).not.toHaveBeenCalled();
    for (const stop of stops) stop();
    client.unmount();
    client.clear();
  });

  // Review fix: a failed read was asked again by the reconnect rule for queries in error.
  it('leaves a failed read alone when the connection returns', async () => {
    const { missedEventsOnConnection } = await import('../../../src/lib/queries/missed-events');
    const client = new QueryClient();
    client.mount();
    api.mockRejectedValue(new ApiError(503, 'history_unavailable', 'Busy'));
    const observer = new QueryObserver(client, projectContinuedQuery(ID));
    const stop = observer.subscribe(() => {});
    await vi.waitFor(() => expect(observer.getCurrentResult().isError).toBe(true));
    expect(api).toHaveBeenCalledTimes(1);
    const onConnection = missedEventsOnConnection(client);
    onConnection(false);
    onConnection(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api).toHaveBeenCalledTimes(1);
    expect(observer.getCurrentResult().isError).toBe(true);
    stop();
    client.unmount();
    client.clear();
  });

  // Review fix: the chat settling again turned `enabled` back on and asked again.
  it('asks once while a view stays mounted, however often the chat settles again', async () => {
    const client = new QueryClient();
    client.mount();
    api.mockRejectedValue(new ApiError(503, 'history_unavailable', 'Busy'));
    // One latch per mounted view, as useProjectContinued keeps it.
    const latch = continuedReadLatch();
    const options = (needed: boolean) => ({
      ...projectContinuedQuery(ID),
      enabled: latch(ID, needed),
    });
    const observer = new QueryObserver(client, options(false));
    const stop = observer.subscribe(() => {});
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api).not.toHaveBeenCalled();
    observer.setOptions(options(true));
    await vi.waitFor(() => expect(observer.getCurrentResult().isError).toBe(true));
    expect(api).toHaveBeenCalledTimes(1);
    for (const needed of [false, true, false, true]) {
      observer.setOptions(options(needed));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(api).toHaveBeenCalledTimes(1);
    stop();

    // The view mounted again (a new latch) asks once more.
    const again = continuedReadLatch();
    const remounted = new QueryObserver(client, {
      ...projectContinuedQuery(ID),
      enabled: again(ID, true),
    });
    const stopAgain = remounted.subscribe(() => {});
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(2));
    stopAgain();
    client.unmount();
    client.clear();
  });

  it('keeps a latch to the project it was asked for', () => {
    const latch = continuedReadLatch();
    expect(latch(ID, false)).toBe(false);
    expect(latch(ID, true)).toBe(true);
    expect(latch(ID, false)).toBe(true);
    expect(latch('00000000d2', false)).toBe(false);
    expect(latch('00000000d2', true)).toBe(true);
    expect(latch(ID, false)).toBe(false);
  });
});
