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
  dropContinuePreflights,
  readContinues,
  startContinue,
} = await import('../../../src/features/past-chats/continue/queries');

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
