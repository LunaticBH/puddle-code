import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import {
  frontendShutdownAcceptedSchema,
  frontendShutdownProgressSchema,
  frontendShutdownReviewSchema,
  frontendStatusSchema,
} from '@puddle/shared';
import { startUiServer } from '../../src/lib/serve/ui-server.js';
import { frontendShutdownFixture } from '../helpers/frontend-shutdown.js';

async function gateway(withShutdown = true) {
  const f = await frontendShutdownFixture();
  const ui = await startUiServer({
    assetsDir: f.home,
    authHome: f.home,
    identity: 'local',
    port: 0,
    target: { host: '127.0.0.1', port: 1 },
    authority: f.authority,
    ...(withShutdown ? { shutdown: f.engine } : {}),
  });
  f.cleanup(() => ui.close());
  const invitation = new URLSearchParams(new URL(ui.createInvitation()).hash.slice(1)).get(
    'invite',
  );
  const admitted = await fetch(ui.origin + '/frontend/bootstrap', {
    method: 'POST',
    headers: { origin: ui.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ invitation }),
  });
  const { credential } = (await admitted.json()) as { credential: string };
  const http = (
    path: string,
    method: string,
    body?: unknown,
    headers: Record<string, string> = {},
    signal?: AbortSignal,
  ) =>
    fetch(ui.origin + path, {
      method,
      headers: {
        origin: ui.origin,
        authorization: `Bearer ${credential}`,
        'content-type': 'application/json',
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  const review = async () =>
    frontendShutdownReviewSchema.parse(await (await http('/frontend/shutdown', 'GET')).json());
  const confirm = (
    reviewed: Awaited<ReturnType<typeof review>>,
    attempt_id = randomUUID(),
    signal?: AbortSignal,
  ) =>
    http(
      '/frontend/shutdown',
      'POST',
      {
        review_id: reviewed.review_id,
        fingerprint: reviewed.fingerprint,
        attempt_id,
        consented: reviewed.owners.filter((owner) => owner.working).map((o) => o.session_id),
      },
      {},
      signal,
    );
  return { ...f, ui, credential, http, review, confirm };
}

it('requires the exact origin and browser authority, and refuses malformed requests', async () => {
  const f = await gateway();
  const reviewed = await f.review();
  expect(reviewed.daemon_stop).toBe('service');
  expect((await f.http('/frontend/shutdown', 'GET', undefined, { authorization: '' })).status).toBe(
    401,
  );
  const body = {
    review_id: reviewed.review_id,
    fingerprint: reviewed.fingerprint,
    attempt_id: randomUUID(),
    consented: [],
  };
  expect(
    (await f.http('/frontend/shutdown', 'POST', body, { origin: 'https://foreign.example.test' }))
      .status,
  ).toBe(403);
  expect((await f.http('/frontend/shutdown', 'POST', body, { origin: '' })).status).toBe(403);
  for (const bad of [
    { ...body, keep_working: true },
    { ...body, attempt_id: 'not-a-uuid' },
    { abandon: randomUUID(), consented: [] },
  ])
    expect((await f.http('/frontend/shutdown', 'POST', bad)).status).toBe(400);
  for (const query of ['?attempt=bad', `?attempt=${randomUUID()}&attempt=${randomUUID()}`, '?x=1'])
    expect((await f.http('/frontend/shutdown' + query, 'GET')).status).toBe(400);
  expect((await f.http('/frontend/shutdown?attempt=' + randomUUID(), 'POST', body)).status).toBe(
    400,
  );
  expect((await f.http('/frontend/shutdown', 'DELETE')).status).toBe(405);
  expect((await f.http('/frontend/shutdown?attempt=' + randomUUID(), 'GET')).status).toBe(404);
  expect(f.daemon.sent('stop-sessions')).toEqual([]);
});

it('answers 202 only after acceptance, then serves progress from memory', async () => {
  const f = await gateway();
  const reviewed = await f.review();
  const attempt_id = randomUUID();
  const response = await f.confirm(reviewed, attempt_id);
  expect(response.status).toBe(202);
  expect(frontendShutdownAcceptedSchema.parse(await response.json())).toEqual({ attempt_id });
  expect(f.daemon.attempt?.attempt_id).toBe(attempt_id);
  await f.engine.settled();
  const progress = await f.http(`/frontend/shutdown?attempt=${attempt_id}`, 'GET');
  expect(frontendShutdownProgressSchema.parse(await progress.json()).phase).toBe('stopped');
  const status = frontendStatusSchema.parse(await (await f.http('/frontend/status', 'GET')).json());
  expect(status).toMatchObject({ stopped_on_request: true, daemon_stop: 'service' });
});

it('leaves nothing stopped when the browser closes before acceptance', async () => {
  const f = await gateway();
  const reviewed = await f.review();
  let release!: () => void;
  f.daemon.acceptance = new Promise<void>((resolve) => {
    release = resolve;
  });
  const browser = new AbortController();
  const pending = f.confirm(reviewed, randomUUID(), browser.signal).catch(() => null);
  await vi.waitFor(() => expect(f.daemon.sent('stop-sessions')).toHaveLength(1));
  browser.abort();
  await pending;
  const [stop] = f.daemon.sent('stop-sessions');
  await vi.waitFor(() => expect(f.daemon.released).toContain(stop!.channel));
  release();
  await new Promise((resolve) => setImmediate(resolve));
  expect(f.daemon.attempt).toBeNull();
  expect(f.helperCalls.filter((call) => call.verb === 'stop')).toEqual([]);
});

it('allows one mutation at a time and answers a lost daemon without detail', async () => {
  const f = await gateway();
  const reviewed = await f.review();
  let release!: () => void;
  f.daemon.acceptance = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = f.confirm(reviewed);
  await vi.waitFor(() => expect(f.daemon.sent('stop-sessions')).toHaveLength(1));
  expect((await f.confirm(reviewed)).status).toBe(409);
  release();
  expect((await first).status).toBe(202);
  await f.engine.settled();

  const second = await f.review();
  vi.spyOn(f.engine, 'start').mockRejectedValueOnce(new Error('/private/path SECRET_TOKEN'));
  const failed = await f.confirm(second);
  expect(failed.status).toBe(503);
  expect(await failed.text()).not.toMatch(/private\/path|SECRET_TOKEN/);

  const lost = randomUUID();
  f.daemon.attempt = null;
  f.daemon.stoppingPolls = Number.POSITIVE_INFINITY;
  f.daemon.onStatus = () => void f.stopControl();
  expect((await f.confirm(await f.review(), lost)).status).toBe(202);
  await f.engine.settled();
  const unknown = await f.http(`/frontend/shutdown?attempt=${lost}`, 'GET');
  expect(unknown.status).toBe(503);
  expect(await unknown.text()).not.toMatch(/status|channel|lost/i);
  expect(f.helperCalls.filter((call) => call.attempt === lost && call.verb === 'stop')).toEqual([]);
});

it('abandons an earlier attempt through the same route', async () => {
  const f = await gateway();
  const reviewed = await f.review();
  f.daemon.stoppingPolls = Number.POSITIVE_INFINITY;
  const attempt_id = randomUUID();
  expect((await f.confirm(reviewed, attempt_id)).status).toBe(202);
  const abandoned = await f.http('/frontend/shutdown', 'POST', { abandon: attempt_id });
  expect(abandoned.status).toBe(200);
  expect(await abandoned.json()).toEqual({ attempt_id });
  await f.engine.settled();
  expect(f.daemon.sent('abandon')).toHaveLength(1);
});

it('adds the shut down fields to the frontend status and probes only when asked', async () => {
  const f = await gateway();
  const status = frontendStatusSchema.parse(await (await f.http('/frontend/status', 'GET')).json());
  expect(status).toMatchObject({
    upstream: 'ready',
    stopped_on_request: false,
    daemon_stop: 'service',
  });
  const probe = vi.spyOn(f.engine, 'status');
  expect((await f.http('/frontend/status?probe=1', 'GET')).status).toBe(200);
  expect(probe).toHaveBeenLastCalledWith(true);
  expect((await f.http('/frontend/status', 'GET')).status).toBe(200);
  expect(probe).toHaveBeenLastCalledWith(false);
  for (const query of ['?probe=2', '?probe=1&probe=1', '?other=1'])
    expect((await f.http('/frontend/status' + query, 'GET')).status).toBe(400);

  const without = await gateway(false);
  const plain = await (await without.http('/frontend/status', 'GET')).json();
  expect(plain).not.toHaveProperty('daemon_stop');
  expect(plain).not.toHaveProperty('stopped_on_request');
  expect((await without.http('/frontend/shutdown', 'GET')).status).toBe(404);
});
