import { afterEach, expect, it, vi } from 'vitest';
import { codexBridgeFixture } from '../../../helpers/agents/codex.js';

// Peer agents X36: a Codex launch with a positional prompt is not askable
// until its launch turn completes, and each fallback names its reason.
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const started = (threadId: string, id: string) => ({
  method: 'turn/started',
  params: { threadId, turn: { id, status: 'inProgress' } },
});
const completed = (threadId: string, id: string) => ({
  method: 'turn/completed',
  params: { threadId, turn: { id, status: 'completed', items: [] } },
});
const batch = (messages: unknown[]) => ({ method: 'fixture/batch', params: { messages } });
const bound = (f: Awaited<ReturnType<typeof codexBridgeFixture>>) =>
  f.signals.some((signal) => 'event' in signal && signal.event === 'session_start');

it('keeps the control not ready until a launch prompt’s turn completes', async () => {
  const f = await codexBridgeFixture(undefined, { prompt: 'Read the note.' });
  cleanups.push(() => f.close());
  const control = f.resource.control!;
  // One candidate order (XF20): the launch turn's start arrives before the
  // thread/start reply, so the bridge has no thread to bind the control to yet.
  f.socket.send(
    JSON.stringify([
      { id: 1, method: 'thread/start', params: {} },
      batch([started('main', 'launch'), { id: 1, result: { thread: { id: 'main' } } }]),
    ]),
  );
  await vi.waitFor(() => expect(bound(f)).toBe(true));
  expect(control.ready).toBe(false);
  await expect(control.ask('question', new AbortController().signal)).rejects.toThrow(
    'Agent is busy or not ready',
  );
  expect(f.readyReports()).toBe(0);
  f.socket.send(JSON.stringify(batch([completed('main', 'launch')])));
  await vi.waitFor(() => expect(control.ready).toBe(true));
  expect(f.readyReports()).toBe(1);
  expect(await control.ask('question', new AbortController().signal)).toBe('answer');
  expect(f.unavailable()).toBe(false);
});

it('stays ready after the bind without a launch prompt, as before', async () => {
  const f = await codexBridgeFixture();
  cleanups.push(() => f.close());
  f.socket.send(
    JSON.stringify([
      { id: 1, method: 'thread/start', params: {} },
      batch([{ id: 1, result: { thread: { id: 'main' } } }]),
    ]),
  );
  await vi.waitFor(() => expect(bound(f)).toBe(true));
  expect(f.resource.control!.ready).toBe(true);
  expect(f.readyReports()).toBe(0);
});

it('reports client_closed when the terminal’s connection closes before disposal', async () => {
  const f = await codexBridgeFixture();
  cleanups.push(() => f.close());
  f.socket.send(
    JSON.stringify([
      { id: 1, method: 'thread/start', params: {} },
      batch([{ id: 1, result: { thread: { id: 'main' } } }]),
    ]),
  );
  await vi.waitFor(() => expect(bound(f)).toBe(true));
  f.socket.terminate();
  await vi.waitFor(() => expect(f.unavailable()).toBe(true));
  expect(f.reasons).toEqual(['client_closed']);
});

it('reports signal_failed when the owner refuses the bind', async () => {
  const f = await codexBridgeFixture(undefined, { refuseSignals: true });
  cleanups.push(() => f.close());
  f.socket.send(
    JSON.stringify([
      { id: 1, method: 'thread/start', params: {} },
      batch([{ id: 1, result: { thread: { id: 'main' } } }]),
    ]),
  );
  await vi.waitFor(() => expect(f.unavailable()).toBe(true));
  expect(f.reasons[0]).toBe('signal_failed');
});
