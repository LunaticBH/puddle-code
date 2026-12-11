import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readRuntimeJson } from '../../../src/runtime/ownership/storage.js';
import { setup } from '../../helpers/runtime-fixture.js';

/**
 * K15 review: a launch that sent no prompt reports `waiting_input` once its
 * agent starts (a Resume, a new session with no first message, a switch that
 * sent nothing, auto-resume at boot). That wait follows no work, so it must
 * not raise "Waiting for your input". A turn that ends afterwards still does.
 */
it('raises no attention for the wait at the start of a launch that sent nothing', async () => {
  const f = await setup('interactive');
  const hook = readRuntimeJson(join(f.home, `${f.launch.identity.session_id}.signals.json`)) as {
    url: string;
    nonce: string;
  };
  const signal = async (data: object) => {
    const response = await fetch(hook.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nonce: hook.nonce, ...data }),
    });
    expect(response.status).toBe(204);
    await response.arrayBuffer();
  };
  await signal({
    event: 'session_start',
    agent_session_ref: 'resumed',
    cwd: f.home,
    source: 'resume',
  });
  await f.client.request({ t: 'inspect' });
  expect(f.client.state?.agent?.status).toBe('waiting_input');
  expect(f.client.state?.attention).toBeNull();
  // The agent's own wait at the end of a turn is attention, as before.
  await signal({ state: 'working' });
  await signal({ state: 'waiting_input' });
  await f.client.request({ t: 'inspect' });
  expect(f.client.state?.attention).toMatchObject({ reason: 'waiting_input' });
});

it('raises attention when a status hook says the agent waits after a quiet start', async () => {
  const f = await setup('interactive');
  const hook = readRuntimeJson(join(f.home, `${f.launch.identity.session_id}.signals.json`)) as {
    url: string;
    nonce: string;
  };
  const signal = async (data: object) => {
    const response = await fetch(hook.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nonce: hook.nonce, ...data }),
    });
    expect(response.status).toBe(204);
    await response.arrayBuffer();
  };
  await signal({
    event: 'session_start',
    agent_session_ref: 'first',
    cwd: f.home,
    source: 'startup',
  });
  await f.client.request({ t: 'inspect' });
  expect(f.client.state?.attention).toBeNull();
  // The hook's own word (Claude's Notification) is evidence of a wait the owner asked for.
  await signal({ state: 'waiting_input' });
  await f.client.request({ t: 'inspect' });
  expect(f.client.state?.attention).toMatchObject({ reason: 'waiting_input' });
});
