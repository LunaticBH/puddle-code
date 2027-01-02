import { QueryClient } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import {
  applySessionPrompt,
  applySessionStatus,
  applySessionRename,
  sessionPromptsOnConnection,
  sessionRefreshes,
} from '../../../src/lib/queries/session-events';

it('applies an agent-prompt push to every cached row of its session (fork 60)', () => {
  const client = new QueryClient();
  const session = { id: 'session', status: 'waiting_input' };
  const other = { id: 'other', status: 'running', pending_prompt: null };
  client.setQueryData(['sessions', 'profile'], [session, other]);
  client.setQueryData(['project', 'project'], { sessions: [session, other] });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const pending_prompt = {
    id: '22222222-2222-4222-8222-222222222222',
    opened_at: '2026-12-07T10:00:00.000Z',
    kind: 'permission' as const,
    tool_name: 'Bash',
    preview: { tool: 'Bash', command: 'npm test' },
  };
  const rows = () => [
    client.getQueryData<Array<Record<string, unknown>>>(['sessions', 'profile'])!,
    client.getQueryData<{ sessions: Array<Record<string, unknown>> }>(['project', 'project'])!
      .sessions,
  ];
  applySessionPrompt(client, { session: 'session', pending_prompt });
  for (const [first, second] of rows()) {
    expect(first).toEqual({ ...session, pending_prompt });
    expect(second).toEqual(other);
  }
  applySessionPrompt(client, { session: 'session', pending_prompt: null });
  for (const [first] of rows()) expect(first).toEqual({ ...session, pending_prompt: null });
  // Unknown again: the field goes, so nothing reads as "none open".
  applySessionPrompt(client, { session: 'session' });
  for (const [first] of rows()) expect(first).toEqual(session);
  expect(invalidate).not.toHaveBeenCalled();
  client.clear();
});

it('reads cached prompts as unknown across a socket outage and rereads them on reconnect', () => {
  // `agent-prompt` is announced once per change: one missed while the socket
  // was down would otherwise stay in the cache, open or "none open".
  const client = new QueryClient();
  const pending_prompt = {
    id: '22222222-2222-4222-8222-222222222222',
    opened_at: '2026-12-07T10:00:00.000Z',
    kind: 'permission' as const,
    preview: {},
  };
  const open = { id: 'open', status: 'waiting_input', pending_prompt };
  const none = { id: 'none', status: 'running', pending_prompt: null };
  const unknown = { id: 'unknown', status: 'running' };
  client.setQueryData(['sessions', 'profile'], [open, none, unknown]);
  client.setQueryData(['project', 'project'], { name: 'p', sessions: [open, none, unknown] });
  client.setQueryData(['project-catalogue'], { kept: true });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const onConnection = sessionPromptsOnConnection(client);
  // The first connection reads nothing again.
  onConnection(true);
  expect(invalidate).not.toHaveBeenCalled();
  expect(client.getQueryData(['sessions', 'profile'])).toEqual([open, none, unknown]);
  onConnection(false);
  const stripped = [
    { id: 'open', status: 'waiting_input' },
    { id: 'none', status: 'running' },
    unknown,
  ];
  expect(client.getQueryData(['sessions', 'profile'])).toEqual(stripped);
  expect(client.getQueryData(['project', 'project'])).toEqual({ name: 'p', sessions: stripped });
  expect(invalidate).not.toHaveBeenCalled();
  onConnection(true);
  expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
    ['sessions'],
    ['project'],
  ]);
  // A later connection without an outage between reads nothing again.
  onConnection(true);
  expect(invalidate).toHaveBeenCalledTimes(2);
  expect(client.getQueryData(['project-catalogue'])).toEqual({ kept: true });
  client.clear();
});

it('updates all cached lists from pushes without invalidation or network requests', () => {
  const client = new QueryClient();
  const session = {
    id: 'session',
    status: 'running',
    title: 'before',
    agent_title: 'native',
    osc_title: 'terminal',
  };
  client.setQueryData(['sessions', 'profile'], [session]);
  client.setQueryData(['project', 'project'], { sessions: [session] });
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  applySessionStatus(client, {
    session: 'session',
    status: 'waiting_input',
    last_activity_at: null,
  });
  applySessionRename(client, { session: 'session', title: 'after' });
  const expected = { ...session, status: 'waiting_input', last_activity_at: null, title: 'after' };
  expect(client.getQueryData(['sessions', 'profile'])).toEqual([expected]);
  expect(client.getQueryData(['project', 'project'])).toEqual({ sessions: [expected] });
  expect(invalidate).not.toHaveBeenCalled();
  applySessionRename(client, {
    session: 'session',
    title: null,
    agent_title: null,
    osc_title: null,
  });
  expect(client.getQueryData(['sessions', 'profile'])).toEqual([
    { ...expected, title: null, agent_title: null, osc_title: null },
  ]);
  client.clear();
});

it('keeps the slow session read and performs a single trailing refresh for changes during it', async () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const refreshes = sessionRefreshes(client);
  try {
    const queryKey = ['sessions', 'profile'];
    client.setQueryData(queryKey, ['cached']);
    const snapshot = Promise.withResolvers<string[]>();
    const read = client.fetchQuery({ queryKey, queryFn: () => snapshot.promise });
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    refreshes.invalidate([], true);
    await vi.advanceTimersByTimeAsync(500);
    refreshes.invalidate([], true);
    expect(invalidate).not.toHaveBeenCalled();
    snapshot.resolve(['updated']);
    await expect(read).resolves.toEqual(['updated']);
    await vi.advanceTimersByTimeAsync(500);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(client.getQueryState(queryKey)?.isInvalidated).toBe(true);
    refreshes.invalidate([], true);
    refreshes.dispose();
    await vi.advanceTimersByTimeAsync(500);
    expect(invalidate).toHaveBeenCalledTimes(1);
  } finally {
    client.clear();
    vi.useRealTimers();
  }
});
