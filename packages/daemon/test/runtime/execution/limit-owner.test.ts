import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { readHostBootIdentity } from '@puddle/shared/node/host-control';
import type { RuntimeEvent } from '@puddle/shared';
import { readRuntimeJson } from '../../../src/runtime/ownership/storage.js';
import type { RuntimeLimit } from '../../../src/runtime/state/limit.js';
import type { RuntimeClient } from '../../../src/runtime/transport/client.js';
import { placement } from '../../helpers/runtime-placement.js';
import { fixtureLine, setup, terminal } from '../../helpers/runtime-fixture.js';

/** The provider-owner fixture records host.limitCondition() after every change. */
function recorded(home: string): RuntimeLimit | null | undefined {
  const file = join(home, 'limit-condition.json');
  if (!existsSync(file)) return undefined;
  return (readRuntimeJson(file) as { condition: RuntimeLimit | null }).condition;
}
async function waitFor(
  home: string,
  test: (condition: RuntimeLimit | null | undefined) => boolean,
) {
  const deadline = Date.now() + 10_000;
  while (!test(recorded(home))) {
    if (Date.now() > deadline)
      throw new Error(`Limit condition stayed ${JSON.stringify(recorded(home))}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return recorded(home);
}
async function signal(home: string, session: string, ref: string) {
  const hook = readRuntimeJson(join(home, `${session}.signals.json`)) as {
    url: string;
    nonce: string;
  };
  const response = await fetch(hook.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      nonce: hook.nonce,
      event: 'session_start',
      agent_session_ref: ref,
      cwd: home,
      source: 'clear',
    }),
    signal: AbortSignal.timeout(5000),
  });
  await response.arrayBuffer();
  expect(response.status).toBe(204);
}
/** The shell echoes the command without the token, then prints it. */
async function printLimit(client: RuntimeClient) {
  await client.request({
    placement: placement(client),
    t: 'input',
    term: 'agent',
    generation: terminal(client.state).generation,
    source: 'human',
    data: fixtureLine(
      "printf 'RUNTIME_LIMIT_%s\\n' REACHED\n",
      "console.log('RUNTIME_LIMIT_' + 'REACHED')",
    ),
  });
}

describe('runtime owner limit condition', () => {
  it('reports the condition in owner state and announces every change', async () => {
    const { client } = await setup('interactive');
    const announced: Array<RuntimeLimit | null> = [];
    client.on('event', (event: RuntimeEvent) => {
      if (event.t === 'limit-state') announced.push(event.limit);
    });
    await client.request({ t: 'inspect' });
    expect(client.state!.agent?.limit_events).toBe(1);
    expect(client.state!.limit).toBeNull();
    await printLimit(client);
    await vi.waitFor(() => expect(announced).toHaveLength(1));
    await client.request({ t: 'inspect' });
    expect(client.state!.limit).toEqual(announced[0]);
    expect(announced[0]).toMatchObject({ source: 'screen' });
    await client.request({
      placement: placement(client),
      t: 'kill-terminal',
      term: 'agent',
      generation: terminal(client.state).generation,
    });
    await vi.waitFor(() => expect(announced).toEqual([expect.anything(), null]));
    await client.request({ t: 'inspect' });
    expect(client.state!.limit).toBeNull();
  });

  it('tags the current segment and clears on a native conversation switch', async () => {
    const { home, launch, client } = await setup('interactive');
    await signal(home, launch.identity.session_id, 'native-first');
    // The second conversation opens a segment of its own.
    await signal(home, launch.identity.session_id, 'native-second');
    await client.request({ t: 'inspect' });
    const segment = client.state!.history.current.id;
    expect(segment).not.toBe(launch.identity.runtime_id);
    const replay = await client.request({ t: 'events', after: 0 });
    if (replay.t !== 'events') throw new Error('Expected retained events');
    await client.request({
      t: 'bind-placement',
      binding: { segment_id: segment, session_id: randomUUID(), through: replay.page.through },
    });
    await printLimit(client);
    expect(await waitFor(home, (value) => !!value)).toMatchObject({
      source: 'screen',
      segment_id: segment,
    });
    await signal(home, launch.identity.session_id, 'native-third');
    await waitFor(home, (value) => value === null);
  });

  it('clears when the agent terminal is killed', async () => {
    const { home, launch, client } = await setup('interactive');
    await printLimit(client);
    // Before any conversation the owner is still in its first segment.
    expect(await waitFor(home, (value) => !!value)).toMatchObject({
      source: 'screen',
      segment_id: launch.identity.runtime_id,
    });
    await client.request({
      placement: placement(client),
      t: 'kill-terminal',
      term: 'agent',
      generation: terminal(client.state).generation,
    });
    await waitFor(home, (value) => value === null);
  });

  it('clears on a deliberate stop', async () => {
    const { home, client, owner } = await setup('interactive');
    await printLimit(client);
    await waitFor(home, (value) => value?.source === 'screen');
    const exited = once(owner.child, 'exit');
    await client.request({ placement: placement(client), t: 'stop' });
    await exited;
    expect(recorded(home)).toBeNull();
  });

  // K26.13: a service manager's SIGTERM at a reboot is nobody's choice to end
  // the chat, so the limit it waits at survives into the final state. Windows
  // cannot deliver SIGTERM to a child: it ends the process without a handler.
  it.skipIf(process.platform === 'win32')(
    'keeps the condition when a signal stops the owner with reboot evidence',
    async () => {
      const bootId = await readHostBootIdentity();
      const { home, launch, client, owner } = await setup('interactive', { bootId });
      await printLimit(client);
      await waitFor(home, (value) => value?.source === 'screen');
      const exited = once(owner.child, 'exit');
      owner.child.kill('SIGTERM');
      await exited;
      expect(recorded(home)).toMatchObject({
        source: 'screen',
        segment_id: launch.identity.runtime_id,
      });
    },
  );

  it('keeps the condition after the agent exits on its own', async () => {
    const { home, launch, client, owner } = await setup('interactive');
    await printLimit(client);
    await waitFor(home, (value) => value?.source === 'screen');
    const exited = once(owner.child, 'exit');
    await client.request({
      placement: placement(client),
      t: 'input',
      term: 'agent',
      generation: terminal(client.state).generation,
      source: 'human',
      data: fixtureLine('exit\n', 'process.exit(0)'),
    });
    await exited;
    expect(recorded(home)).toMatchObject({
      source: 'screen',
      segment_id: launch.identity.runtime_id,
    });
  });
});
