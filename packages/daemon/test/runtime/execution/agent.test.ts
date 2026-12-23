import { placement } from '../../helpers/runtime-placement.js';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { LifecycleLaunchContext } from '../../../src/agents/adapter.js';
import { RuntimeAgent } from '../../../src/runtime/execution/agent.js';
import { writeLifecycleFallback } from '../../../src/runtime/execution/lifecycle-fallback.js';
import { fakeAdapter } from '../../helpers/daemon-fixtures.js';
import { atomicPrivateJson } from '@puddle/shared/node';
import { RuntimeClient } from '../../../src/runtime/transport/client.js';
import {
  acquireRuntimeControllerWhenAvailable,
  readRuntimeJson,
  runtimeDirectory,
} from '../../../src/runtime/ownership/storage.js';
import { readRuntimeJournal } from '../../../src/runtime/state/journal.js';
import {
  clients,
  controllers,
  fixtureLine,
  launchOwner,
  launchOwnerWhenAvailable,
  prepare,
  setup,
  terminal,
  waitForOwner,
  waitForSnapshot,
} from '../../helpers/runtime-fixture.js';

// Counts the fallback writes of in-process agents; the real writer still runs.
// Owners launched as their own processes never see this mock.
vi.mock('../../../src/runtime/execution/lifecycle-fallback.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../src/runtime/execution/lifecycle-fallback.js')>();
  return { ...actual, writeLifecycleFallback: vi.fn(actual.writeLifecycleFallback) };
});

function hook(home: string, session: string) {
  return readRuntimeJson(join(home, `${session}.signals.json`)) as {
    url: string;
    nonce: string;
    port: number;
    pid: number;
    helpers: string;
    node: string;
    turnState: string;
  };
}
async function send(target: ReturnType<typeof hook>, body: Record<string, unknown>) {
  const response = await fetch(target.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ nonce: target.nonce, ...body }),
    signal: AbortSignal.timeout(5000),
  });
  await response.arrayBuffer();
  return response.status;
}
async function sidecar(port: number) {
  const response = await fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(5000) });
  return (await response.json()) as { pid: number; counter: number };
}

describe('runtime-owned provider resources', () => {
  it('supplies owned helpers to both provider control and its PTY despite captured overrides', async () => {
    const { home, launch, controller, directory } = prepare('interactive');
    launch.capture_env = { enabled: true, values: { CAPTURED_FOR_TEST: 'seed' } };
    Object.assign(launch.main.env, {
      PUDDLE_AGENT_HELPER_DIR: '/invalid/captured/helpers',
      PUDDLE_AGENT_HELPER_NODE: '/invalid/captured/node',
      PUDDLE_AGENT_TURN_STATE_DIR: '/invalid/captured/state',
    });
    atomicPrivateJson(join(directory, 'launch.json'), launch);
    const owner = launchOwner(home, launch.identity.runtime_id, 'provider-owner.mjs');
    await waitForOwner(owner, directory);
    expect(hook(home, launch.identity.session_id)).toMatchObject({
      helpers: join(directory, 'helpers'),
      node: realpathSync(process.execPath),
      turnState: join(directory, 'hook-state'),
      captured: 'seed',
    });
    const client = await RuntimeClient.open(home, launch, controller.record);
    clients.push(client);
    const term = terminal(client.state);
    await client.request({
      placement: placement(client),
      t: 'input',
      term: 'agent',
      generation: term.generation,
      source: 'human',
      data: fixtureLine(
        '"$PUDDLE_AGENT_HELPER_NODE" "$PUDDLE_AGENT_HELPER_DIR/puddle-signal.mjs"; printf \'captured-%s\\n\' "$CAPTURED_FOR_TEST"\n',
        "process.stdout.write(require('node:child_process').spawnSync(process.env.PUDDLE_AGENT_HELPER_NODE, [require('node:path').join(process.env.PUDDLE_AGENT_HELPER_DIR, 'puddle-signal.mjs')]).stdout.toString()); console.log('captured-' + process.env.CAPTURED_FOR_TEST)",
      ),
    });
    await waitForSnapshot(client, term.generation, 'pinned-runtime-helper');
    await waitForSnapshot(client, term.generation, 'captured-seed');
  });

  it('takes the adapter’s listed variables out of the agent, from the daemon’s and captured values alike', async () => {
    const { home, launch, controller, directory } = prepare('interactive');
    launch.environment = { ...launch.environment, PUDDLE_TEST_UNSET: 'from-daemon' };
    launch.capture_env = {
      enabled: true,
      values: { PUDDLE_TEST_UNSET_CAPTURED: 'from-shell', CAPTURED_FOR_TEST: 'kept' },
    };
    atomicPrivateJson(join(directory, 'launch.json'), launch);
    const owner = launchOwner(home, launch.identity.runtime_id, 'provider-owner.mjs');
    await waitForOwner(owner, directory);
    const client = await RuntimeClient.open(home, launch, controller.record);
    clients.push(client);
    const term = terminal(client.state);
    await client.request({
      placement: placement(client),
      t: 'input',
      term: 'agent',
      generation: term.generation,
      source: 'human',
      data: fixtureLine(
        'printf \'gone-[%s][%s]-%s\\n\' "$PUDDLE_TEST_UNSET" "$PUDDLE_TEST_UNSET_CAPTURED" "$CAPTURED_FOR_TEST"\n',
        "console.log('gone-[' + (process.env.PUDDLE_TEST_UNSET ?? '') + '][' + (process.env.PUDDLE_TEST_UNSET_CAPTURED ?? '') + ']-' + process.env.CAPTURED_FOR_TEST)",
      ),
    });
    await waitForSnapshot(client, term.generation, 'gone-[][]-kept');
  });

  it.each(['interactive', 'headless'] as const)(
    'retains %s sidecars and exact lifecycle observations without a controller',
    async (mode) => {
      const { home, launch, controller, client, owner, directory } = await setup(mode);
      const original = terminal(client.state);
      const signal = hook(home, launch.identity.session_id);
      const before = await sidecar(signal.port);
      expect(client.state?.agent).toMatchObject({
        native_sync: 'full',
        sidecar_pids: [before.pid],
      });
      expect(client.state?.agent?.hidden_ports).toContain(signal.port);
      expect(client.state?.agent?.hidden_ports).toContain(Number(new URL(signal.url).port));
      client.close();
      controller.release();
      const first = {
        event: 'session_start',
        agent_session_ref: 'native-first',
        cwd: home,
        source: 'startup',
      };
      expect(await send(signal, first)).toBe(204);
      expect(await send(signal, { state: 'waiting_input' })).toBe(204);
      expect(
        await send(signal, {
          ...first,
          agent_session_ref: 'native-fork',
          parent_agent_session_ref: 'native-first',
          source: 'fork',
        }),
      ).toBe(204);
      const replacement = await acquireRuntimeControllerWhenAvailable(home);
      controllers.push(replacement);
      const next = await RuntimeClient.open(home, launch, replacement.record);
      clients.push(next);
      expect(terminal(next.state).pid).toBe(original.pid);
      expect(next.state?.agent).toMatchObject({
        native_sync: 'full',
        status: 'waiting_input',
        agent_session_ref: 'native-fork',
      });
      expect(next.state?.attention).toBeNull(); // A native switch is not a fresh completion.
      expect(await sidecar(signal.port)).toEqual({ pid: before.pid, counter: before.counter + 1 });
      const replay = await next.request({ t: 'events', after: 0 });
      if (replay.t !== 'events') throw new Error('Expected retained lifecycle events');
      expect(
        replay.page.events
          .filter((event) => event.t === 'native-lifecycle')
          .map((event) => event.lifecycle.agent_session_ref),
      ).toEqual(['native-first', 'native-fork']);
      expect(JSON.stringify(replay)).not.toContain(signal.nonce);
      await next.request({
        t: 'bind-placement',
        binding: {
          segment_id: next.state!.history.current.id,
          session_id: randomUUID(),
          through: replay.page.through,
        },
      });
      const exited = once(owner.child, 'exit');
      await next.request({ placement: placement(next), t: 'stop' });
      await exited;
      expect(() => process.kill(before.pid, 0)).toThrow();
      expect(readRuntimeJournal(directory, launch.identity).events.at(-1)).toMatchObject({
        t: 'exit',
        term: 'agent',
      });
    },
  );

  it('rejects unrelated authority, browser origins and malformed lifecycle data', async () => {
    const { home, launch, client } = await setup('interactive');
    const signal = hook(home, launch.identity.session_id);
    expect(await send(signal, { nonce: 'x'.repeat(36), state: 'waiting_input' })).toBe(404);
    expect(await send(signal, { nonce: launch.secret, state: 'waiting_input' })).toBe(404);
    expect(await send(signal, { event: 'session_start', cwd: home, source: 'clear' })).toBe(404);
    expect(
      await send(signal, {
        event: 'session_start',
        agent_session_ref: 'x'.repeat(201),
        cwd: home,
        source: 'clear',
      }),
    ).toBe(404);
    const response = await fetch(signal.url, {
      method: 'POST',
      headers: { origin: 'http://localhost:7433', 'content-type': 'application/json' },
      body: JSON.stringify({ nonce: signal.nonce, state: 'waiting_input' }),
    });
    expect(response.status).toBe(403);
    await response.arrayBuffer();
    await client.request({ t: 'inspect' });
    expect(client.state?.agent?.agent_session_ref).toBeNull();
  });

  it('stops a colliding incoming runtime while the existing conversation keeps running', async () => {
    const { home, launch, controller, client } = await setup('interactive');
    const first = hook(home, launch.identity.session_id);
    const native = {
      event: 'session_start',
      agent_session_ref: 'shared-native',
      cwd: home,
      source: 'resume',
    };
    expect(await send(first, native)).toBe(204);
    const competing = {
      ...launch,
      identity: {
        ...launch.identity,
        runtime_id: randomUUID(),
        incarnation: randomUUID(),
        launch_id: randomUUID(),
        session_id: randomUUID(),
      },
    };
    const directory = runtimeDirectory(home, competing.identity.runtime_id);
    atomicPrivateJson(join(directory, 'launch.json'), competing);
    const incoming = await launchOwnerWhenAvailable(
      home,
      competing.identity.runtime_id,
      'provider-owner.mjs',
    );
    await waitForOwner(incoming, directory);
    const second = hook(home, competing.identity.session_id);
    const exited = once(incoming.child, 'exit');
    // The losing owner's socket can close while its hook receives the response.
    await send(second, native).catch(() => {});
    await exited;
    expect(readRuntimeJournal(directory, competing.identity).events).toContainEqual(
      expect.objectContaining({ t: 'native-collision', agent_session_ref: 'shared-native' }),
    );
    const next = await RuntimeClient.open(home, launch, controller.record);
    clients.push(next);
    expect(terminal(next.state).pid).toBe(terminal(client.state).pid);
    expect(await sidecar(first.port)).toMatchObject({ pid: first.pid });
    expect(() => process.kill(second.pid, 0)).toThrow();
  });

  it('falls back on unsupported interactive integration and refuses unsupported headless execution', async () => {
    for (const mode of ['interactive', 'headless'] as const) {
      const { home, launch, controller, directory } = prepare(mode);
      launch.main.env['PUDDLE_TEST_UNSUPPORTED'] = '1';
      atomicPrivateJson(join(directory, 'launch.json'), launch);
      const owner = launchOwner(home, launch.identity.runtime_id, 'provider-owner.mjs');
      if (mode === 'headless') {
        const [code] = await once(owner.child, 'exit');
        expect(code).not.toBe(0);
        expect(owner.errors()).toContain('Unsupported test version');
        expect(readRuntimeJson(join(directory, 'state.json'))).toMatchObject({
          state: 'failed',
          agent: { status: 'exited' },
        });
      } else {
        await waitForOwner(owner, directory);
        const client = await RuntimeClient.open(home, launch, controller.record);
        clients.push(client);
        expect(client.state?.agent?.native_sync).toBe('fallback');
        const term = terminal(client.state);
        await client.request({
          placement: placement(client),
          t: 'input',
          term: 'agent',
          generation: term.generation,
          source: 'human',
          data: fixtureLine(
            "stty -echo; printf 'fallback-running\\n'\n",
            "console.log('fallback-' + 'running')",
          ),
        });
        await waitForSnapshot(client, term.generation, 'fallback-running');
      }
    }
  });
});

describe('the first lifecycle fallback reason (peer agents X36)', () => {
  const FILE = 'lifecycle-fallback.json';
  function runtimeWith(
    prepareLifecycleLaunch: (context: LifecycleLaunchContext) => unknown,
    options?: ConstructorParameters<typeof RuntimeAgent>[5],
  ) {
    const { home, launch, directory } = prepare('interactive');
    const state = vi.fn();
    const adapter = {
      ...fakeAdapter({ id: 'runtime-test' }),
      prepareLifecycleLaunch,
    } as ReturnType<typeof fakeAdapter>;
    const runtime = new RuntimeAgent(
      home,
      launch,
      adapter,
      {
        writeInput: vi.fn(),
        lifecycle: vi.fn(),
        collision: vi.fn(),
        state,
      },
      undefined,
      options,
    );
    return { runtime, directory, state };
  }
  const read = (directory: string) =>
    JSON.parse(readFileSync(join(directory, FILE), 'utf8')) as Record<string, unknown>;

  it('writes the first reason once, and a later report changes nothing', async () => {
    let provider!: LifecycleLaunchContext;
    const control = { ready: true, ask: vi.fn(async () => 'answer') };
    const { runtime, directory } = runtimeWith(async (context) => {
      provider = context;
      return { args: context.args, control, dispose: async () => {} };
    });
    try {
      await runtime.prepare();
      expect(existsSync(join(directory, FILE))).toBe(false);
      provider.reportLifecycleUnavailable?.('signal_failed');
      provider.reportLifecycleUnavailable?.('client_closed');
      provider.reportLifecycleUnavailable?.();
    } finally {
      await runtime.close();
    }
    const record = read(directory);
    expect(Object.keys(record).sort()).toEqual(['at', 'reason', 'version']);
    expect(record).toMatchObject({ version: 1, reason: 'signal_failed' });
    expect(Number.isNaN(Date.parse(String(record['at'])))).toBe(false);
    expect(readFileSync(join(directory, FILE), 'utf8').endsWith('}\n')).toBe(true);
    expect(existsSync(join(directory, `${FILE}.tmp`))).toBe(false);
  });

  it('names an adapter that gives no reason unspecified', async () => {
    let provider!: LifecycleLaunchContext;
    const { runtime, directory } = runtimeWith(async (context) => {
      provider = context;
      return { args: context.args, dispose: async () => {} };
    });
    try {
      await runtime.prepare();
      provider.reportLifecycleUnavailable?.();
    } finally {
      await runtime.close();
    }
    expect(read(directory)).toMatchObject({ reason: 'unspecified' });
  });

  it('writes start_failed when preparation throws', async () => {
    const { runtime, directory } = runtimeWith(async () => {
      throw new Error('Codex app-server did not become ready');
    });
    try {
      await runtime.prepare();
      expect(runtime.state().native_sync).toBe('fallback');
    } finally {
      await runtime.close();
    }
    expect(read(directory)).toMatchObject({ version: 1, reason: 'start_failed' });
  });

  it('keeps a reason reported during preparation when preparation then throws (X36 review)', async () => {
    const writes = vi.mocked(writeLifecycleFallback);
    const before = writes.mock.calls.length;
    const { runtime, directory } = runtimeWith(async (context) => {
      context.reportLifecycleUnavailable?.('signal_failed');
      throw new Error('Codex app-server did not become ready');
    });
    try {
      await runtime.prepare();
      expect(runtime.state().native_sync).toBe('fallback');
    } finally {
      await runtime.close();
    }
    expect(read(directory)).toMatchObject({ version: 1, reason: 'signal_failed' });
    expect(writes.mock.calls.slice(before).map((call) => call[2])).toEqual(['signal_failed']);
  });

  it('drops client_closed when the agent exits within the grace (X36 review)', async () => {
    // An ordinary exit closes the terminal's bridge connection first, and the
    // owner closes the agent only once it has seen the PTY exit.
    let provider!: LifecycleLaunchContext;
    const { runtime, directory } = runtimeWith(async (context) => {
      provider = context;
      return { args: context.args, dispose: async () => {} };
    });
    try {
      await runtime.prepare();
      provider.reportLifecycleUnavailable?.('client_closed');
      // The latch still moves at once: only the evidence file waits.
      expect(runtime.state().native_sync).toBe('fallback');
      provider.reportLifecycleUnavailable?.('signal_failed');
    } finally {
      await runtime.close();
    }
    expect(existsSync(join(directory, FILE))).toBe(false);
  });

  it('writes client_closed when the agent outlives the grace (X36 review)', async () => {
    let provider!: LifecycleLaunchContext;
    const { runtime, directory } = runtimeWith(
      async (context) => {
        provider = context;
        return { args: context.args, dispose: async () => {} };
      },
      { clientClosedGraceMs: 0 },
    );
    try {
      await runtime.prepare();
      provider.reportLifecycleUnavailable?.('client_closed');
      await vi.waitFor(() => expect(existsSync(join(directory, FILE))).toBe(true));
    } finally {
      await runtime.close();
    }
    expect(read(directory)).toMatchObject({ version: 1, reason: 'client_closed' });
  });

  it('writes nothing for a launch that keeps its exact control', async () => {
    const { runtime, directory } = runtimeWith(async (context) => ({
      args: context.args,
      dispose: async () => {},
    }));
    try {
      await runtime.prepare();
    } finally {
      await runtime.close();
    }
    expect(existsSync(join(directory, FILE))).toBe(false);
  });

  it('republishes its state when the control turns ready on its own', async () => {
    let provider!: LifecycleLaunchContext;
    const control = { ready: false, ask: vi.fn(async () => 'answer') };
    const { runtime, state } = runtimeWith(async (context) => {
      provider = context;
      return { args: context.args, control, dispose: async () => {} };
    });
    try {
      await runtime.prepare();
      const published = state.mock.calls.length;
      expect(state.mock.calls.at(-1)?.[0]).toMatchObject({ control_ready: false });
      control.ready = true;
      provider.reportControlReady?.();
      expect(state.mock.calls.length).toBe(published + 1);
      expect(state.mock.calls.at(-1)?.[0]).toMatchObject({ control_ready: true });
    } finally {
      await runtime.close();
    }
  });
});

describe('the checked agent screen (peer agents X41)', () => {
  /**
   * An owner whose agent screen is a fake: `text` is what the next capture
   * reads, and the revision moves on each `print`, as the emulator's accepted
   * output count does. `during` runs while a capture's text read is pending.
   */
  function screenWorld(
    mode: 'interactive' | 'headless',
    observers: { revision?: boolean; rows?: boolean; limitText?: RegExp } = {},
  ) {
    const { home, launch } = prepare(mode);
    const world = {
      text: 'composer',
      /** The joined read, which only the status detector may use (X49). */
      joined: 'rule and composer joined',
      joinedReads: 0,
      rev: 1 as number | null,
      during: () => {},
      contexts: [] as LifecycleLaunchContext[],
    };
    const resource = async (context: LifecycleLaunchContext) => {
      world.contexts.push(context);
      return { args: context.args, dispose: async () => {} };
    };
    const base = fakeAdapter({ id: 'runtime-test' });
    const adapter = {
      ...base,
      ...(observers.limitText
        ? { statusPatterns: { ...base.statusPatterns, limitReached: [observers.limitText] } }
        : {}),
      prepareLifecycleLaunch: resource,
      prepareHeadlessLaunch: resource,
    } as ReturnType<typeof fakeAdapter>;
    const runtime = new RuntimeAgent(home, launch, adapter, {
      writeInput: vi.fn(),
      lifecycle: vi.fn(),
      collision: vi.fn(),
      state: vi.fn(),
      screen: async () => {
        world.joinedReads += 1;
        return world.joined;
      },
      ...(observers.rows === false
        ? {}
        : {
            screenRows: async () => {
              world.during();
              return world.text;
            },
          }),
      ...(observers.revision === false ? {} : { screenRevision: () => world.rev }),
    });
    const print = (data: string) => {
      if (world.rev !== null) world.rev += 1;
      runtime.output(data);
    };
    return { world, runtime, print };
  }

  it('gives an interactive launch the screen', async () => {
    const { world, runtime } = screenWorld('interactive');
    try {
      await runtime.prepare();
      expect(world.contexts).toHaveLength(1);
      expect(world.contexts[0]!.screen).toBeDefined();
    } finally {
      await runtime.close();
    }
  });

  it('captures the text with the revision read before it', async () => {
    const { world, runtime, print } = screenWorld('interactive');
    try {
      await runtime.prepare();
      const screen = world.contexts[0]!.screen!;
      world.rev = 7;
      world.text = 'ready composer';
      // Output accepted while the text is read moves the revision past the one returned.
      world.during = () => print('late');
      expect(await screen.capture()).toEqual({ text: 'ready composer', revision: 7 });
      expect(screen.revision()).toBe(8);
      world.rev = null;
      world.during = () => {};
      expect(await screen.capture()).toEqual({ text: 'ready composer', revision: null });
    } finally {
      await runtime.close();
    }
  });

  it('reads a later revision after more output, with no await', async () => {
    const { world, runtime, print } = screenWorld('interactive');
    try {
      await runtime.prepare();
      const screen = world.contexts[0]!.screen!;
      const before = screen.revision();
      print('more');
      const after = screen.revision();
      expect(before).toBe(1);
      expect(after).toBe(2);
    } finally {
      await runtime.close();
    }
  });

  it('calls each listener once per chunk, and none once removed or closed', async () => {
    const { world, runtime, print } = screenWorld('interactive');
    await runtime.prepare();
    const screen = world.contexts[0]!.screen!;
    const first = vi.fn();
    const second = vi.fn();
    const removeFirst = screen.onOutput(first);
    screen.onOutput(second);
    print('chunk');
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    removeFirst();
    print('chunk');
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
    // A listener that throws neither stops the others nor the owner's output path.
    const failing = vi.fn(() => {
      throw new Error('listener failed');
    });
    const third = vi.fn();
    screen.onOutput(failing);
    screen.onOutput(third);
    expect(() => print('chunk')).not.toThrow();
    expect(failing).toHaveBeenCalledTimes(1);
    expect(third).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(3);
    await runtime.close();
    print('after close');
    const late = vi.fn();
    screen.onOutput(late)();
    print('after close');
    expect(second).toHaveBeenCalledTimes(3);
    expect(third).toHaveBeenCalledTimes(1);
    expect(late).not.toHaveBeenCalled();
  });

  it('gives a headless launch no screen', async () => {
    const { world, runtime } = screenWorld('headless');
    try {
      await runtime.prepare();
      expect(world.contexts).toHaveLength(1);
      expect(world.contexts[0]!.screen).toBeUndefined();
    } finally {
      await runtime.close();
    }
  });

  it('gives the control the rows as drawn, never the joined read (X49)', async () => {
    const { world, runtime } = screenWorld('interactive');
    try {
      await runtime.prepare();
      const screen = world.contexts[0]!.screen!;
      world.text = 'rule\ncomposer row';
      expect(await screen.capture()).toEqual({ text: 'rule\ncomposer row', revision: 1 });
      expect(world.joinedReads).toBe(0);
    } finally {
      await runtime.close();
    }
  });

  it('gives no screen when the owner cannot read the rows as drawn (X49)', async () => {
    const { world, runtime } = screenWorld('interactive', { rows: false });
    try {
      await runtime.prepare();
      expect(world.contexts[0]!.screen).toBeUndefined();
    } finally {
      await runtime.close();
    }
  });

  it('gives no screen when the owner has no screen revision', async () => {
    const { world, runtime } = screenWorld('interactive', { revision: false });
    try {
      await runtime.prepare();
      expect(world.contexts[0]!.screen).toBeUndefined();
    } finally {
      await runtime.close();
    }
  });

  it('runs listeners only after the status detector has read the chunk', async () => {
    const { world, runtime, print } = screenWorld('interactive', { limitText: /LIMIT-HIT/ });
    try {
      await runtime.prepare();
      const screen = world.contexts[0]!.screen!;
      const seen: { status: string; limit: string | null }[] = [];
      screen.onOutput(() =>
        seen.push({ status: runtime.state().status, limit: runtime.limitSource() }),
      );
      expect(runtime.state().status).toBe('starting');
      expect(runtime.limitSource()).toBeNull();
      // Both the status and the limit come from this one chunk, so a listener
      // run before the detector reads it would see 'starting' and no limit.
      print('LIMIT-HIT');
      expect(seen).toEqual([{ status: 'running', limit: 'screen' }]);
    } finally {
      await runtime.close();
    }
  });

  it('drops every listener on close and keeps none added after it', async () => {
    const { world, runtime } = screenWorld('interactive');
    await runtime.prepare();
    const screen = world.contexts[0]!.screen!;
    const removeOnce = screen.onOutput(() => {});
    expect(removeOnce()).toBe(true);
    expect(removeOnce()).toBe(false);
    const removeKept = screen.onOutput(() => {});
    await runtime.close();
    // Close already removed it, so its own removal finds nothing.
    expect(removeKept()).toBe(false);
    // A listener added after close was never kept.
    expect(screen.onOutput(() => {})()).toBe(false);
  });
});

describe('the quiet wait when an input gate opens (peer agents X42)', () => {
  /**
   * A promptless interactive launch whose control is held by an input gate:
   * it reports ready on its own, with no lifecycle or status signal to say so.
   */
  function gatedWorld(prompt?: string) {
    const { home, launch } = prepare('interactive');
    if (prompt !== undefined) launch.provider = { ...launch.provider!, prompt };
    const state = vi.fn();
    const control = { ready: false, ask: vi.fn(async () => 'answer') };
    const contexts: LifecycleLaunchContext[] = [];
    const adapter = {
      ...fakeAdapter({ id: 'runtime-test' }),
      prepareLifecycleLaunch: async (context: LifecycleLaunchContext) => {
        contexts.push(context);
        return { args: context.args, control, dispose: async () => {} };
      },
    } as ReturnType<typeof fakeAdapter>;
    const runtime = new RuntimeAgent(home, launch, adapter, {
      writeInput: vi.fn(),
      lifecycle: vi.fn(),
      collision: vi.fn(),
      state,
    });
    const open = () => {
      control.ready = true;
      contexts[0]!.reportControlReady?.();
    };
    return { runtime, state, open, contexts };
  }

  it('publishes a quiet waiting_input once, when the gate opens before any status signal', async () => {
    const { runtime, state, open } = gatedWorld();
    try {
      await runtime.prepare();
      expect(runtime.state()).toMatchObject({ status: 'starting', control_ready: false });
      const published = state.mock.calls.length;
      open();
      expect(state.mock.calls.length).toBe(published + 1);
      expect(state.mock.calls.at(-1)).toEqual([
        expect.objectContaining({ status: 'waiting_input', control_ready: true }),
        true,
      ]);
    } finally {
      await runtime.close();
    }
  });

  it('leaves the status to a status signal that came first', async () => {
    const { runtime, state, open, contexts } = gatedWorld();
    try {
      await runtime.prepare();
      contexts[0]!.reportStatus?.('working');
      open();
      expect(state.mock.calls.at(-1)).toEqual([
        expect.objectContaining({ status: 'running', control_ready: true }),
        false,
      ]);
    } finally {
      await runtime.close();
    }
  });

  it('leaves a launch with a prompt to its launch turn', async () => {
    const { runtime, state, open } = gatedWorld('launch task');
    try {
      await runtime.prepare();
      open();
      expect(state.mock.calls.at(-1)).toEqual([
        expect.objectContaining({ status: 'starting', control_ready: true }),
        false,
      ]);
    } finally {
      await runtime.close();
    }
  });
});
