import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LifecycleLaunchContext } from '../../../src/agents/adapter.js';
import { interactiveResource } from '../../../src/agents/interactive/control.js';
import { TURN_ERRORS } from '../../../src/agents/turn-errors.js';
import { RuntimeAgent } from '../../../src/runtime/execution/agent.js';
import { agentTerminalInput } from '../../../src/runtime/execution/agent-input.js';
import { fakeAdapter } from '../../helpers/daemon-fixtures.js';
import { prepare } from '../../helpers/runtime-fixture.js';

/**
 * A chat resumed with no prompt reads as waiting once its composer is drawn,
 * with a page open or not (peer agents X50). Real run 5 saw a switched chat
 * read `running` for minutes while its CLI sat at an empty composer: the
 * open page's terminal sent one focus-out report, the owner took it for the
 * owner's keys, and the draft guard kept the idle read from ever passing.
 *
 * The control is the real shared interactive control with an input gate,
 * fed by a fake screen and hand-made composer rules. The clock is faked, so
 * the gate's settle time passes without a real wait.
 */
const SETTLE = 750;
const COMPOSER = 'reply text\n--- composer ---\n> \n--- footer ---';
const DRAWING = 'Resuming conversation...';
/** A ready composer holding the owner's word, for the empty rule's test (X52). */
const DRAFTED = 'reply text\n--- composer ---\n> w\n--- footer ---';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.useRealTimers();
});

async function resumed(options: { prompt?: string; empty?: boolean } = {}) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { home, launch } = prepare('interactive');
  const ref = randomUUID();
  launch.provider = {
    ...launch.provider!,
    resume_ref: ref,
    ...(options.prompt === undefined ? {} : { prompt: options.prompt }),
  };
  const screen = { text: DRAWING, revision: 1 };
  const contexts: LifecycleLaunchContext[] = [];
  const adapter = {
    ...fakeAdapter({ id: 'runtime-test' }),
    prepareLifecycleLaunch: async (context: LifecycleLaunchContext) => {
      contexts.push(context);
      return interactiveResource(context, home, '\x1b', {
        // With the empty rule a drafted composer is ready too, so only the
        // empty rule can keep the guard there (X52 review).
        ready: (text) => text === COMPOSER || (!!options.empty && text === DRAFTED),
        holds: () => false,
        ...(options.empty ? { empty: (text: string) => text === COMPOSER } : {}),
      });
    },
  } as ReturnType<typeof fakeAdapter>;
  const runtime = new RuntimeAgent(home, launch, adapter, {
    writeInput: vi.fn(),
    lifecycle: vi.fn(),
    collision: vi.fn(),
    state: vi.fn(),
    screenRows: async () => screen.text,
    screenRevision: () => screen.revision,
  });
  cleanups.push(() => runtime.close());
  await runtime.prepare();
  const turns = { interrupt: vi.fn() };
  const retire = vi.fn();
  return {
    runtime,
    turns,
    retire,
    /** A viewer's message to the agent terminal, as the owner's input path takes it. */
    viewer: (data: string) => agentTerminalInput(runtime, turns, data, 'human', retire),
    start: () =>
      contexts[0]!.receiveSignal!({
        nonce: contexts[0]!.signalNonce,
        event: 'session_start',
        agent_session_ref: ref,
        cwd: home,
        source: 'resume',
      }),
    /** The CLI draws its composer, then stays still for the settle time. */
    draw: async (text = COMPOSER, settles = 1) => {
      screen.text = text;
      screen.revision += 1;
      runtime.output('\x1b[2J\x1b[H> ');
      await vi.advanceTimersByTimeAsync(settles * SETTLE + 50);
    },
  };
}

describe('the idle read of a resume with no prompt (X50)', () => {
  it('waits once the composer settles when a focus-out report arrived first', async () => {
    const f = await resumed();
    f.viewer('\x1b[O');
    expect(f.turns.interrupt).not.toHaveBeenCalled();
    expect(f.retire).not.toHaveBeenCalled();
    f.start();
    await f.draw();
    expect(f.runtime.state()).toMatchObject({ status: 'waiting_input', control_ready: true });
  });

  it('waits once the composer settles when an owner key arrived first, and still refuses an ask', async () => {
    const f = await resumed();
    f.viewer('x');
    expect(f.turns.interrupt).toHaveBeenCalledWith(TURN_ERRORS.humanInput);
    expect(f.retire).toHaveBeenCalledOnce();
    f.start();
    await f.draw();
    // The agent waits at its prompt, but the key may be a draft in its
    // composer, so automated asks stay refused until a native turn starts.
    expect(f.runtime.state()).toMatchObject({ status: 'waiting_input', control_ready: false });
    await expect(
      f.runtime.control()!.ask('question', new AbortController().signal),
    ).rejects.toThrow(TURN_ERRORS.interactiveNotReady);
  });

  it('never waits on a launch that carries a prompt', async () => {
    const f = await resumed({ prompt: 'Continue.' });
    f.viewer('\x1b[O');
    f.start();
    await f.draw();
    expect(f.runtime.state().status).not.toBe('waiting_input');
  });
});

/**
 * A key that starts no turn keeps the chat closed to asks only while its
 * composer holds text (peer agents X52, D39), and the owner's published status
 * does not move while he types.
 */
describe('the draft guard after keys that start no turn (X52)', () => {
  it('stays waiting while the owner types, and reopens to asks on a quiet empty composer', async () => {
    const f = await resumed({ empty: true });
    f.start();
    await f.draw();
    expect(f.runtime.state()).toMatchObject({ status: 'waiting_input', control_ready: true });
    f.viewer('\x1b[A');
    expect(f.runtime.state()).toMatchObject({ status: 'waiting_input', control_ready: false });
    // A word typed: the composer holds text, so the guard stays.
    f.viewer('w');
    await f.draw(DRAFTED, 3);
    expect(f.runtime.state()).toMatchObject({ status: 'waiting_input', control_ready: false });
    // The word erased: the composer settles empty, stays quiet one more
    // settle time for a late echo, and the owner republishes.
    f.viewer('\x7f');
    await f.draw(COMPOSER, 2);
    expect(f.runtime.state()).toMatchObject({ status: 'waiting_input', control_ready: true });
  });
});
