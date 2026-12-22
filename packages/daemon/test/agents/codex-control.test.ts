import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CODEX_LAUNCH_TURN_CAP_MS,
  CODEX_LAUNCH_TURN_DEADLINE_MS,
  CodexControl,
} from '../../src/agents/codex/control.js';

function fixture() {
  const control = new CodexControl();
  const sent: Array<Record<string, unknown>> = [];
  control.connect((message) => sent.push(message));
  control.bind('thread');
  const abort = new AbortController();
  return { control, sent, abort };
}
const item = (turnId: string, text: string, phase = 'final_answer') => ({
  method: 'item/completed',
  params: { threadId: 'thread', turnId, item: { type: 'agentMessage', text, phase } },
});
const completed = (id: string, status = 'completed') => ({
  method: 'turn/completed',
  params: { threadId: 'thread', turn: { id, status, items: [] } },
});

describe('Codex exact scripted turns', () => {
  it('does not leave the main conversation busy after a side-thread turn starts', () => {
    const f = fixture();
    f.control.client({ method: 'turn/start', params: { threadId: 'review' } });
    expect(f.control.ready).toBe(true);
    f.control.client({ method: 'turn/start', params: { threadId: 'thread' } });
    expect(f.control.ready).toBe(false);
    f.control.server(completed('human'));
    expect(f.control.ready).toBe(true);
    f.control.disconnect();
  });
  it('correlates RPC, thread and turn; forwards notifications and excludes commentary', async () => {
    const f = fixture();
    const result = f.control.ask('task', f.abort.signal, { type: 'object' });
    expect(f.sent[0]).toMatchObject({
      method: 'turn/start',
      params: { outputSchema: { type: 'object' } },
    });
    expect(
      f.control.server({
        id: f.sent[0]!.id,
        result: { turn: { id: 'owned', status: 'inProgress' } },
      }),
    ).toBe(true);
    f.control.client({
      method: 'thread/fork',
      params: { threadId: 'thread', attachToSource: true },
    });
    f.control.client({ method: 'turn/start', params: { threadId: 'side' } });
    f.control.server(item('other', 'wrong'));
    f.control.server(item('owned', 'thinking', 'commentary'));
    expect(f.control.server(item('owned', '{"ok":true}'))).toBe(false);
    f.control.server(completed('owned'));
    await expect(result).resolves.toBe('{"ok":true}');
    expect(f.control.ready).toBe(true);
  });

  it('handles completion arriving before the start response', async () => {
    const f = fixture();
    const result = f.control.ask('task', f.abort.signal);
    f.control.server(item('owned', 'finished'));
    f.control.server(completed('owned'));
    f.control.server({
      id: f.sent[0]!.id,
      result: { turn: { id: 'owned', status: 'inProgress' } },
    });
    await expect(result).resolves.toBe('finished');
    expect(f.control.ready).toBe(true);
  });

  it('interrupts a cancelled ask even if the turn id arrives later', async () => {
    const f = fixture();
    const result = f.control.ask('task', f.abort.signal);
    f.abort.abort();
    await expect(result).rejects.toThrow('cancelled');
    expect(f.control.ready).toBe(false);
    f.control.server({
      id: f.sent[0]!.id,
      result: { turn: { id: 'owned', status: 'inProgress' } },
    });
    expect(f.sent[1]).toMatchObject({
      method: 'turn/interrupt',
      params: { threadId: 'thread', turnId: 'owned' },
    });
    f.control.server(completed('owned', 'interrupted'));
    expect(f.control.ready).toBe(true);
  });

  it('rejects busy, failed, disconnected and human-interrupted asks', async () => {
    const f = fixture();
    let result = f.control.ask('task', f.abort.signal);
    await expect(f.control.ask('second', f.abort.signal)).rejects.toThrow('busy');
    f.control.server({ id: f.sent[0]!.id, error: { message: 'denied' } });
    await expect(result).rejects.toThrow('denied');
    result = f.control.ask('task', f.abort.signal);
    f.control.client({ method: 'turn/steer' });
    await expect(result).rejects.toThrow('Human');
    f.control.server(completed('old'));
    result = f.control.ask('task', f.abort.signal);
    f.control.disconnect();
    await expect(result).rejects.toThrow('closed');
  });

  describe('a launch prompt still outstanding (peer agents X36)', () => {
    const terminalTurn = { method: 'turn/start', params: { threadId: 'thread' } };
    function launched(prompt: boolean) {
      const ready = vi.fn();
      const control = new CodexControl(undefined, undefined, { prompt, ready });
      const sent: Array<Record<string, unknown>> = [];
      control.connect((message) => sent.push(message));
      return { control, sent, ready };
    }
    afterEach(() => {
      vi.useRealTimers();
    });

    it('refuses an ask until the launch turn completes, where today the terminal interrupts it', async () => {
      // One candidate order of real run 1 (XF20): an ask sent on the bound
      // thread, then the terminal's own turn/start for the same thread.
      const today = launched(false);
      today.control.bind('thread');
      expect(today.control.ready).toBe(true);
      const interrupted = today.control.ask('task', new AbortController().signal);
      expect(today.sent).toHaveLength(1);
      today.control.client(terminalTurn);
      await expect(interrupted).rejects.toThrow(
        'Human or native input interrupted the automated turn',
      );

      const f = launched(true);
      f.control.bind('thread');
      expect(f.control.ready).toBe(false);
      await expect(f.control.ask('task', new AbortController().signal)).rejects.toThrow(
        'Agent is busy or not ready',
      );
      expect(f.sent).toEqual([]);
      // A terminal request never clears the launch wait.
      f.control.client(terminalTurn);
      expect(f.control.ready).toBe(false);
      f.control.server(completed('launch'));
      expect(f.control.ready).toBe(true);
      expect(f.ready).toHaveBeenCalledOnce();
      const result = f.control.ask('task', new AbortController().signal);
      expect(f.sent).toHaveLength(1);
      f.control.server({
        id: f.sent[0]!.id,
        result: { turn: { id: 'owned', status: 'inProgress' } },
      });
      f.control.server(item('owned', 'answer'));
      f.control.server(completed('owned'));
      await expect(result).resolves.toBe('answer');
      expect(f.ready).toHaveBeenCalledOnce();
      f.control.disconnect();
    });

    it('waits for a launch turn whose start came before the bind', () => {
      const f = launched(true);
      // Before the bind the control ignores the launch turn's start.
      f.control.client(terminalTurn);
      f.control.server({
        method: 'turn/started',
        params: { threadId: 'thread', turn: { id: 'launch', status: 'inProgress' } },
      });
      f.control.bind('thread');
      expect(f.control.ready).toBe(false);
      f.control.server(item('launch', 'note read'));
      expect(f.control.ready).toBe(false);
      f.control.server({
        method: 'turn/completed',
        params: { threadId: 'side', turn: { id: 'other', status: 'completed', items: [] } },
      });
      expect(f.control.ready).toBe(false);
      f.control.server(completed('launch'));
      expect(f.control.ready).toBe(true);
      expect(f.ready).toHaveBeenCalledOnce();
      f.control.disconnect();
    });

    it('becomes ready at the deadline after the bind when no launch event is seen', () => {
      vi.useFakeTimers();
      const f = launched(true);
      vi.advanceTimersByTime(CODEX_LAUNCH_TURN_DEADLINE_MS * 2);
      // The deadline runs from the bind, never from construction.
      expect(f.control.ready).toBe(false);
      f.control.bind('thread');
      vi.advanceTimersByTime(CODEX_LAUNCH_TURN_DEADLINE_MS - 1);
      expect(f.control.ready).toBe(false);
      expect(f.ready).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(f.control.ready).toBe(true);
      expect(f.ready).toHaveBeenCalledOnce();
      // A late launch completion changes nothing.
      f.control.server(completed('launch'));
      expect(f.ready).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
      f.control.disconnect();
    });

    it('postpones the deadline while the bound thread is still active (X36 review)', () => {
      vi.useFakeTimers();
      const f = launched(true);
      f.control.bind('thread');
      vi.advanceTimersByTime(CODEX_LAUNCH_TURN_DEADLINE_MS - 1_000);
      // The launch turn is still producing items on the bound thread.
      f.control.server(item('launch', 'still working'));
      vi.advanceTimersByTime(1_000);
      expect(f.control.ready).toBe(false);
      // Activity on another thread says nothing about the launch turn.
      f.control.server({
        method: 'item/completed',
        params: { threadId: 'side', turnId: 'other', item: { type: 'agentMessage', text: 'x' } },
      });
      vi.advanceTimersByTime(CODEX_LAUNCH_TURN_DEADLINE_MS - 2_000);
      expect(f.control.ready).toBe(false);
      vi.advanceTimersByTime(1_000);
      expect(f.control.ready).toBe(true);
      expect(f.ready).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
      f.control.disconnect();
    });

    it('still turns ready at the absolute cap however active the thread stays', () => {
      vi.useFakeTimers();
      const f = launched(true);
      f.control.bind('thread');
      let elapsed = 0;
      while (elapsed + 30_000 < CODEX_LAUNCH_TURN_CAP_MS) {
        vi.advanceTimersByTime(30_000);
        elapsed += 30_000;
        f.control.server(item('launch', 'still working'));
        expect(f.control.ready).toBe(false);
      }
      vi.advanceTimersByTime(CODEX_LAUNCH_TURN_CAP_MS - elapsed - 1);
      expect(f.control.ready).toBe(false);
      vi.advanceTimersByTime(1);
      expect(f.control.ready).toBe(true);
      expect(f.ready).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
      f.control.disconnect();
    });

    it('keeps the cap from the first bind across a reconnect', () => {
      vi.useFakeTimers();
      const f = launched(true);
      f.control.bind('thread');
      // Keep the thread active up to 10 s before the cap, then reconnect.
      for (let elapsed = 0; elapsed < CODEX_LAUNCH_TURN_CAP_MS - 10_000; elapsed += 10_000) {
        vi.advanceTimersByTime(10_000);
        f.control.server(item('launch', 'still working'));
      }
      expect(f.control.ready).toBe(false);
      f.control.disconnect();
      f.control.connect(() => {});
      f.control.bind('thread');
      vi.advanceTimersByTime(9_999);
      expect(f.control.ready).toBe(false);
      vi.advanceTimersByTime(1);
      expect(f.control.ready).toBe(true);
      f.control.disconnect();
    });

    it('arms no timer without a launch prompt and drops it on disconnect', () => {
      vi.useFakeTimers();
      const plain = launched(false);
      plain.control.bind('thread');
      expect(vi.getTimerCount()).toBe(0);
      const f = launched(true);
      f.control.bind('thread');
      expect(vi.getTimerCount()).toBe(1);
      f.control.disconnect();
      expect(vi.getTimerCount()).toBe(0);
      expect(f.control.ready).toBe(false);
      f.control.connect(() => {});
      f.control.bind('thread');
      expect(vi.getTimerCount()).toBe(1);
      f.control.server(completed('launch'));
      expect(vi.getTimerCount()).toBe(0);
      expect(f.control.ready).toBe(true);
    });
  });

  it('rejects interrupted turns and bounded reply overflow', async () => {
    const f = fixture();
    let result = f.control.ask('task', f.abort.signal);
    f.control.server({
      id: f.sent.at(-1)!.id,
      result: { turn: { id: 'one', status: 'inProgress' } },
    });
    f.control.server(completed('one', 'interrupted'));
    await expect(result).rejects.toThrow('interrupted');
    result = f.control.ask('task', f.abort.signal);
    f.control.server({
      id: f.sent.at(-1)!.id,
      result: { turn: { id: 'two', status: 'inProgress' } },
    });
    f.control.server(item('two', '界'.repeat(100_000)));
    await expect(result).rejects.toThrow('256 KiB');
  });
});
