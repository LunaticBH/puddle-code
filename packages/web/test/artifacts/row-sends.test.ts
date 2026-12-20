/**
 * Artifact row sends outlive their popover (artifacts and schedules A4 review).
 * The popover is not mounted here (the web tests have no DOM). Its mounting is
 * `watchRowSend`, and closing it is the returned release, so these tests drive
 * the store the popover reads exactly as it does.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Session } from '@puddle/shared';

vi.mock('../../src/lib/transport/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  api: vi.fn(),
}));

const { ARTIFACT_CHAT_LOST } = await import('../../src/features/artifacts/queries');
const { clearRowSend, rowSendKey, rowSendState, startRowSend, subscribeRowSends, watchRowSend } =
  await import('../../src/features/artifacts/row-sends');
type Outcome = import('../../src/features/artifacts/queries').ArtifactChatOutcome;

function deferred() {
  let resolve!: (outcome: Outcome | null) => void;
  const promise = new Promise<Outcome | null>((done) => (resolve = done));
  return { promise, resolve };
}

let n = 0;
const freshKey = () => rowSendKey('00000000a1', '/preview/folder', `artifacts/${(n += 1)}.md`);
const flush = () => new Promise((done) => setTimeout(done, 0));

describe('a row send outlives its popover', () => {
  it('refuses a second send for the row while the first is in flight, from a new popover', async () => {
    const key = freshKey();
    const reply = deferred();
    const first = vi.fn(() => reply.promise);
    const second = vi.fn(() => Promise.resolve(null));
    const notify = vi.fn();
    const close = watchRowSend(key);
    expect(startRowSend(key, first, notify)).toBe(true);
    close();
    // The popover opened again for the same row shows the send in flight.
    const reopen = watchRowSend(key);
    expect(rowSendState(key)).toEqual({ kind: 'sending' });
    expect(startRowSend(key, second, notify)).toBe(false);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    reopen();
    reply.resolve({ kind: 'uncertain', message: ARTIFACT_CHAT_LOST });
    await flush();
  });

  it('keeps a lost reply for the row after the popover closed, and says it in a toast', async () => {
    const key = freshKey();
    const reply = deferred();
    const notify = vi.fn();
    const close = watchRowSend(key);
    startRowSend(key, () => reply.promise, notify);
    close();
    reply.resolve({ kind: 'uncertain', message: ARTIFACT_CHAT_LOST });
    await flush();
    expect(notify).toHaveBeenCalledExactlyOnceWith(ARTIFACT_CHAT_LOST);
    expect(rowSendState(key)).toEqual({ kind: 'said', message: ARTIFACT_CHAT_LOST });
    // Opening the popover again offers no new send until the owner closes the message.
    const again = vi.fn(() => Promise.resolve(null));
    expect(startRowSend(key, again, notify)).toBe(false);
    expect(again).not.toHaveBeenCalled();
    clearRowSend(key);
    expect(rowSendState(key)).toBeUndefined();
    expect(startRowSend(key, again, notify)).toBe(true);
    await flush();
  });

  it("keeps a refusal's message the same way, and shows no toast while the popover is open", async () => {
    const key = freshKey();
    const notify = vi.fn();
    const close = watchRowSend(key);
    const message = 'Open a chat in this project on personal once.';
    startRowSend(key, () => Promise.resolve({ kind: 'refused', message }), notify);
    await flush();
    expect(rowSendState(key)).toEqual({ kind: 'said', message });
    expect(notify).not.toHaveBeenCalled();
    close();
  });

  it('clears a started send at once, and never clears a send in flight', async () => {
    const key = freshKey();
    const reply = deferred();
    const listener = vi.fn();
    const stop = subscribeRowSends(listener);
    startRowSend(key, () => reply.promise, vi.fn());
    clearRowSend(key);
    expect(rowSendState(key)).toEqual({ kind: 'sending' });
    reply.resolve({ kind: 'started', session: {} as Session });
    await flush();
    expect(rowSendState(key)).toBeUndefined();
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
  });

  it('keeps sends of different rows apart', async () => {
    const one = freshKey();
    const two = freshKey();
    const reply = deferred();
    startRowSend(one, () => reply.promise, vi.fn());
    expect(startRowSend(two, () => Promise.resolve(null), vi.fn())).toBe(true);
    reply.resolve(null);
    await flush();
  });
});
