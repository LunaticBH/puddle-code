import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Hono } from 'hono';
import {
  PEER_REPLY_HEADER,
  PEER_ROUTE_ERRORS,
  PEER_ROUTE_LIMITS,
  peerWhoamiResponseSchema,
} from '@puddle/shared';
import {
  agentPeerRoutes,
  PeerRouteError,
  type PeerRouteSpec,
} from '../../src/http/routes/agent-peer/guard.js';
import { agentPeerReadRoutes } from '../../src/http/routes/agent-peer/read.js';
import { HostAdmission } from '../../src/host/lifecycle/admission.js';
import { PeerFloodGuard, PEER_FLOOD } from '../../src/peers/limits.js';
import { deferred, peerGrantWorld, type PeerGrantWorld } from '../helpers/peer-grant-world.js';

/**
 * The guard of the agent peer routes (peer agents X11, roadmap 3.11 and the
 * request flood guard of 3.6). The real grant store and the real read rows,
 * the guide included (X27), answer here. The rows for verbs later packages
 * build (report, start, a long-poll, a chat status) are fakes that record their
 * calls, so the guard's rules for them are pinned now.
 */

const PORT = 40_511;
const HOST = `127.0.0.1:${PORT}`;

let world: PeerGrantWorld | null = null;
afterEach(async () => {
  await world?.dispose();
  world = null;
});

interface Calls {
  [name: string]: number;
}

function rig(options: { flood?: PeerFloodGuard; maintenance?: boolean } = {}) {
  const w = peerGrantWorld(PORT);
  world = w;
  const calls: Calls = {};
  const count = (name: string) => (calls[name] = (calls[name] ?? 0) + 1);
  const gates = { start: deferred(), wait: deferred(), status: deferred() };
  const hooks: { during?: () => void } = {};
  const fakes: PeerRouteSpec[] = [
    {
      method: 'POST',
      path: '/chats/:id/report',
      scopes: ['caller', 'child'],
      kind: 'mutate',
      body: z.strictObject({ request_id: z.string(), text: z.string() }),
      handle: () => (count('report'), { body: { ok: true } }),
    },
    {
      method: 'POST',
      path: '/chats',
      scopes: ['caller'],
      kind: 'mutate',
      body: z.strictObject({ request_id: z.string(), text: z.string() }),
      handle: async ({ body }) => {
        count('start');
        hooks.during?.();
        if (calls.startGate) await gates.start.promise;
        return { status: 202, body: { request_id: (body as { request_id: string }).request_id } };
      },
    },
    {
      method: 'GET',
      path: '/chats/:id',
      scopes: ['caller'],
      kind: 'read',
      handle: async () => {
        count('status');
        hooks.during?.();
        if (calls.statusGate) await gates.status.promise;
        return { body: { status: 'running' } };
      },
    },
    {
      method: 'GET',
      path: '/asks/:id',
      scopes: ['caller'],
      kind: 'read',
      query: z.strictObject({
        wait: z
          .string()
          .regex(/^\d{1,2}$/)
          .optional(),
      }),
      wait: {
        key: ({ params, query }) =>
          (query as { wait?: string }).wait === undefined ? null : params.id!,
        settled: ({ params }) => params.id === 'settled',
      },
      handle: async ({ immediate, query }) => {
        count(immediate ? 'waitNow' : (query as { wait?: string }).wait ? 'waitOpen' : 'askStatus');
        if (!immediate && (query as { wait?: string }).wait) await gates.wait.promise;
        return { body: { immediate } };
      },
    },
  ];
  const reads = agentPeerReadRoutes({
    sessions: w.sessions,
    accounts: w.accounts,
    profiles: w.profiles,
    links: w.links,
    adapters: {
      has: () => false,
      get: () => {
        throw new Error('no adapter');
      },
    },
  });
  const app = new Hono();
  app.route(
    '/agent-peer',
    agentPeerRoutes(
      {
        grants: w.grants,
        runtimes: w.runtimes,
        ...(options.flood ? { flood: options.flood } : {}),
        ...(options.maintenance
          ? {
              admission: {
                enter: () => {
                  throw new Error('held');
                },
                pausing: () => AbortSignal.abort(),
              },
            }
          : {}),
      },
      [...reads, ...fakes],
    ),
  );
  const call = (
    path: string,
    init: {
      method?: string;
      token?: string | null;
      authorization?: string;
      helper?: string | null;
      headers?: Record<string, string>;
      body?: string;
      host?: string;
    } = {},
  ) => {
    const headers: Record<string, string> = { host: init.host ?? HOST };
    if (init.authorization !== undefined) headers.authorization = init.authorization;
    else if (init.token) headers.authorization = `Bearer ${init.token}`;
    if (init.helper !== null) headers['puddle-peer-helper'] = init.helper ?? '1';
    Object.assign(headers, init.headers ?? {});
    return app.request(`/agent-peer${path}`, {
      method: init.method ?? 'GET',
      headers,
      ...(init.body !== undefined ? { body: init.body } : {}),
    });
  };
  const json = (body: unknown) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { w, calls, gates, hooks, call, json };
}

async function caller(w: PeerGrantWorld) {
  const runtime = w.launch(w.root);
  const route = await w.attach(runtime);
  expect(route?.scope).toBe('caller');
  return { runtime, token: route!.token, reply: route!.reply };
}

async function child(w: PeerGrantWorld) {
  const id = w.chat(w.root);
  const runtime = w.launch(id, { origin: 'remote' });
  const route = await w.attach(runtime);
  expect(route?.scope).toBe('child');
  return { id, runtime, token: route!.token, reply: route!.reply };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('the agent peer guard', () => {
  it('answers the probe and whoami with the reply key, and every foreign credential with one 401', async () => {
    const { w, call } = rig();
    const me = await caller(w);
    const probe = await call('', { token: me.token });
    expect(probe.status).toBe(200);
    expect(probe.headers.get(PEER_REPLY_HEADER)).toBe(me.reply);
    expect(probe.headers.get('cache-control')).toBe('no-store');
    expect(await probe.json()).toEqual({ helpers: [1, 2, 3, 4, 5] });
    const whoami = await call('/whoami', { token: me.token });
    expect(whoami.status).toBe(200);
    const who = peerWhoamiResponseSchema.parse(await whoami.json());
    expect(who).toMatchObject({ chat_id: w.root, scope: 'caller', depth: 0, open_asks: 0 });

    // An old token after rotation, a retired runtime's token, the reply key.
    const rotated = await caller(w);
    const stale = rotated.token;
    await w.attach(rotated.runtime);
    const retired = await caller(w);
    w.grants.retired(retired.runtime);
    await w.grants.settled();
    const foreign = [
      { authorization: '' },
      { authorization: 'Basic abc' },
      { authorization: 'bearer ' + me.token },
      { authorization: 'Bearer ' },
      { token: 'pp_' + 'a'.repeat(64) },
      { token: 'pp_short' },
      { token: me.reply },
      { token: stale },
      { token: retired.token },
      { token: 'hh_' + 'a'.repeat(64) },
    ];
    const bodies = new Set<string>();
    for (const credential of foreign) {
      const response = await call('/whoami', credential);
      expect(response.status, JSON.stringify(credential)).toBe(401);
      expect(response.headers.get(PEER_REPLY_HEADER)).toBeNull();
      bodies.add(await response.text());
    }
    const none = await call('/whoami', { token: null });
    expect(none.status).toBe(401);
    bodies.add(await none.text());
    expect([...bodies]).toEqual([
      JSON.stringify({
        error: { code: 'not_set_up', message: PEER_ROUTE_ERRORS.not_set_up.message },
      }),
    ]);
  });

  it('refuses a wrong host, any Origin, a bad method and an unknown path before the token', async () => {
    const { w, call } = rig();
    const me = await caller(w);
    for (const host of ['localhost:1', `example.com:${PORT}`, '127.0.0.1', `10.0.0.2:${PORT}`]) {
      const response = await call('/whoami', { token: me.token, host });
      expect(response.status, host).toBe(403);
      expect((await response.json()).error.code).toBe('forbidden_host');
      expect(response.headers.get(PEER_REPLY_HEADER)).toBeNull();
    }
    for (const origin of [`http://${HOST}`, 'http://localhost:7433', 'null']) {
      const response = await call('/whoami', { token: me.token, headers: { origin } });
      expect(response.status, origin).toBe(403);
      expect((await response.json()).error.code).toBe('forbidden_origin');
    }
    for (const [method, path] of [
      ['POST', '/whoami'],
      ['DELETE', '/whoami'],
      ['PUT', ''],
      ['GET', '/nothing'],
      ['GET', '/whoami/extra'],
      ['GET', '/chats/a/b/c'],
    ] as const) {
      const response = await call(path, { method, token: me.token });
      expect(response.status, `${method} ${path}`).toBe(404);
      expect((await response.json()).error.code).toBe('not_found');
      expect(response.headers.get(PEER_REPLY_HEADER)).toBeNull();
    }
  });

  it('refuses extra or repeated query keys, extra body keys, a wrong content type and an oversize body', async () => {
    const { w, call, json, calls } = rig();
    const me = await caller(w);
    for (const path of [
      '/whoami?x=1',
      '/peers?provider=a&provider=b',
      '/peers?all=yes',
      '/chats?y=2',
    ]) {
      const response = await call(path, { token: me.token });
      expect(response.status, path).toBe(400);
      expect((await response.json()).error.code).toBe('invalid_request');
      expect(response.headers.get(PEER_REPLY_HEADER)).toBe(me.reply);
    }
    const good = { request_id: 'r-1', text: 'hello' };
    const refusals: Array<[RequestInit & { headers?: Record<string, string> }, number, string]> = [
      [json({ ...good, extra: 1 }), 400, 'invalid_request'],
      [json({ request_id: 'r-1' }), 400, 'invalid_request'],
      [{ ...json(good), body: '{not json' }, 400, 'invalid_request'],
      [{ ...json(good), headers: { 'content-type': 'text/plain' } }, 400, 'invalid_request'],
      [{ ...json(good), headers: {} }, 400, 'invalid_request'],
      [
        json({ request_id: 'r-1', text: 'x'.repeat(PEER_ROUTE_LIMITS.bodyBytes) }),
        413,
        'request_too_large',
      ],
    ];
    for (const [init, status, code] of refusals) {
      const response = await call('/chats', {
        token: me.token,
        method: 'POST',
        headers: init.headers ?? {},
        body: init.body as string,
      });
      expect(response.status, String(init.body).slice(0, 40)).toBe(status);
      expect((await response.json()).error.code).toBe(code);
    }
    expect(calls.start).toBeUndefined();
    const accepted = await call('/chats', { token: me.token, ...json(good) });
    expect(accepted.status).toBe(202);
    expect(await accepted.json()).toEqual({ request_id: 'r-1' });
  });

  it('answers 409 helper_outdated for a helper number it does not serve, before any work', async () => {
    const { w, call, json, calls } = rig();
    const me = await caller(w);
    // Helpers 1 to 5 are served (X47): 6 is the first unknown number.
    for (const helper of [null, '0', '6', 'one', '1, 2', '']) {
      for (const [path, init] of [
        ['', {}],
        ['/whoami', {}],
        ['/guide', {}],
        ['/chats', json({ request_id: 'r', text: 't' })],
      ] as const) {
        const response = await call(path, { token: me.token, helper, ...init });
        expect(response.status, `${String(helper)} ${path}`).toBe(409);
        expect(response.headers.get(PEER_REPLY_HEADER)).toBe(me.reply);
        expect((await response.json()).error.code).toBe('helper_outdated');
      }
    }
    expect(calls).toEqual({});
  });

  it('serves helpers 1 to 5 (X47): a chat keeps the helper it pinned', async () => {
    const { w, call } = rig();
    const me = await caller(w);
    for (const helper of ['1', '2', '3', '4', '5']) {
      const probe = await call('', { token: me.token, helper });
      expect(probe.status, helper).toBe(200);
      const whoami = await call('/whoami', { token: me.token, helper });
      expect(whoami.status, helper).toBe(200);
      expect(whoami.headers.get(PEER_REPLY_HEADER)).toBe(me.reply);
    }
  });

  it('lets a child scope reach only the probe, whoami, guide and report', async () => {
    const { w, call, json, calls } = rig();
    const kid = await child(w);
    for (const path of ['', '/whoami', '/guide']) {
      const response = await call(path, { token: kid.token });
      expect(response.status, path).toBe(200);
    }
    const whoami = await (await call('/whoami', { token: kid.token })).json();
    expect(whoami).toMatchObject({ chat_id: kid.id, scope: 'child', depth: 1 });
    const report = await call(`/chats/${kid.id}/report`, {
      token: kid.token,
      ...json({ request_id: 'r', text: 'done' }),
    });
    expect(report.status).toBe(200);
    for (const [method, path] of [
      ['GET', '/peers'],
      ['GET', '/chats'],
      ['GET', `/chats/${kid.id}`],
      ['GET', '/asks/a1?wait=5'],
      ['POST', '/chats'],
    ] as const) {
      const response = await call(path, {
        token: kid.token,
        ...(method === 'POST' ? json({ request_id: 'r', text: 't' }) : {}),
      });
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(response.headers.get(PEER_REPLY_HEADER)).toBe(kid.reply);
      expect((await response.json()).error.code).toBe('not_permitted');
    }
    // The guide is the real row (X27), so only the fake report counted a call.
    expect(calls).toEqual({ report: 1 });
  });

  it('answers 503 host_maintenance while maintenance holds admission', async () => {
    const { w, call, calls } = rig({ maintenance: true });
    const me = await caller(w);
    const response = await call('/guide', { token: me.token });
    expect(response.status).toBe(503);
    expect(response.headers.get(PEER_REPLY_HEADER)).toBe(me.reply);
    expect((await response.json()).error.code).toBe('host_maintenance');
    expect(calls).toEqual({});
  });

  it('answers a mutating request whose grant rotates during the work with 409 grant_changed and only the request id', async () => {
    const { w, call, json, hooks, calls } = rig();
    const me = await caller(w);
    hooks.during = () => w.grants.attached(me.runtime);
    const response = await call('/chats', {
      token: me.token,
      ...json({ request_id: 'r-9', text: 't' }),
    });
    expect(calls.start).toBe(1);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: { code: 'grant_changed', message: PEER_ROUTE_ERRORS.grant_changed.message },
      request_id: 'r-9',
    });
  });

  it('drops a read whose grant rotates during the work behind the fixed 401', async () => {
    const { w, call, hooks } = rig();
    const me = await caller(w);
    hooks.during = () => w.grants.attached(me.runtime);
    const response = await call(`/chats/${w.root}`, { token: me.token });
    expect(response.status).toBe(401);
    expect(response.headers.get(PEER_REPLY_HEADER)).toBeNull();
    expect((await response.json()).error.code).toBe('not_set_up');
  });

  it('ends an open wait at once when maintenance pauses, so the drain settles', async () => {
    const w = peerGrantWorld(PORT);
    world = w;
    const admission = new HostAdmission();
    const entered = deferred();
    const free = deferred();
    const signals: AbortSignal[] = [];
    const app = new Hono();
    app.route(
      '/agent-peer',
      agentPeerRoutes({ grants: w.grants, runtimes: w.runtimes, admission }, [
        {
          method: 'GET',
          path: '/asks/:id',
          scopes: ['caller'],
          kind: 'read',
          query: z.strictObject({ wait: z.string().optional() }),
          wait: {
            key: ({ params, query }) =>
              (query as { wait?: string }).wait === undefined ? null : params.id!,
          },
          handle: async ({ signal, query }) => {
            signals.push(signal);
            if ((query as { wait?: string }).wait === undefined) return { body: { read: true } };
            entered.resolve();
            // A real wait returns the ask's current status when its signal aborts.
            const aborted = new Promise<void>((resolve) =>
              signal.addEventListener('abort', () => resolve(), { once: true }),
            );
            await Promise.race([free.promise, aborted]);
            return { body: { status: signal.aborted ? 'running' : 'released by the test' } };
          },
        },
      ]),
    );
    const me = await caller(w);
    const headers = { host: HOST, authorization: `Bearer ${me.token}`, 'puddle-peer-helper': '1' };
    try {
      // A read that waits on nothing gets the request's own signal.
      await app.request('/agent-peer/asks/a1', { headers });
      const pending = app.request('/agent-peer/asks/a1?wait=50', { headers });
      await entered.promise;
      const hold = admission.pause();
      // The routine pause of release collection is enough: the wait hears it at once.
      expect(signals[1]!.aborted).toBe(true);
      const response = await pending;
      expect(response.status).toBe(200);
      expect(response.headers.get(PEER_REPLY_HEADER)).toBe(me.reply);
      expect(await response.json()).toEqual({ status: 'running' });
      // Nothing holds admission any more, so the drain settles at once.
      await hold.drain();
      hold.release();
      expect(signals[0]!.aborted).toBe(false);
    } finally {
      free.resolve();
    }
  });

  it('turns a refusal the work throws into its code, with the reply key', async () => {
    const w = peerGrantWorld(PORT);
    world = w;
    const app = new Hono();
    app.route(
      '/agent-peer',
      agentPeerRoutes({ grants: w.grants, runtimes: w.runtimes }, [
        {
          method: 'GET',
          path: '/chats/:id',
          scopes: ['caller'],
          kind: 'read',
          handle: () => {
            throw new PeerRouteError('unknown_chat');
          },
        },
      ]),
    );
    const me = await caller(w);
    const response = await app.request('/agent-peer/chats/x', {
      headers: { host: HOST, authorization: `Bearer ${me.token}`, 'puddle-peer-helper': '1' },
    });
    expect(response.status).toBe(404);
    expect(response.headers.get(PEER_REPLY_HEADER)).toBe(me.reply);
    expect((await response.json()).error.code).toBe('unknown_chat');
  });
});

describe('the request flood guard', () => {
  it('never refuses 40 parallel starts or 100 open waits from one caller', async () => {
    const { w, call, json, calls, gates } = rig();
    const me = await caller(w);
    calls.startGate = 1;
    const starts = Array.from({ length: 40 }, (_, i) =>
      call('/chats', { token: me.token, ...json({ request_id: `r-${i}`, text: 't' }) }),
    );
    const waits = Array.from({ length: 100 }, (_, i) =>
      call(`/asks/a${i}?wait=50`, { token: me.token }),
    );
    for (let i = 0; i < 5; i += 1) await settle();
    expect(calls.start).toBe(40);
    expect(calls.waitOpen).toBe(100);
    // Cheap reads still answer while they are open.
    expect((await call('/whoami', { token: me.token })).status).toBe(200);
    gates.start.resolve();
    gates.wait.resolve();
    const statuses = (await Promise.all([...starts, ...waits])).map((r) => r.status);
    expect(statuses.filter((status) => status === 202)).toHaveLength(40);
    expect(statuses.filter((status) => status === 200)).toHaveLength(100);
  });

  it('answers a second wait on one ask, or a wait on a settled ask, at once', async () => {
    const { w, call, calls, gates } = rig();
    const me = await caller(w);
    const first = call('/asks/a1?wait=50', { token: me.token });
    for (let i = 0; i < 3; i += 1) await settle();
    expect(calls.waitOpen).toBe(1);
    const second = await call('/asks/a1?wait=50', { token: me.token });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ immediate: true });
    const settled = await call('/asks/settled?wait=50', { token: me.token });
    expect(await settled.json()).toEqual({ immediate: true });
    expect(calls.waitNow).toBe(2);
    gates.wait.resolve();
    expect(await (await first).json()).toEqual({ immediate: false });
    // Once the first wait ended, a new wait on the same ask stays open again.
    expect(await (await call('/asks/a1?wait=50', { token: me.token })).json()).toEqual({
      immediate: false,
    });
  });

  it('makes cheap reads over 32 at once wait for a slot, never refusing them', async () => {
    const { w, call, calls, gates } = rig();
    const me = await caller(w);
    calls.statusGate = 1;
    const reads = Array.from({ length: 45 }, () => call(`/chats/${w.root}`, { token: me.token }));
    for (let i = 0; i < 5; i += 1) await settle();
    expect(calls.status).toBe(PEER_FLOOD.running);
    gates.status.resolve();
    const statuses = (await Promise.all(reads)).map((r) => r.status);
    expect(statuses.every((status) => status === 200)).toBe(true);
    expect(calls.status).toBe(45);
  });

  it('answers a burst of cheap reads over 600 a minute with 429 rate_limited and Retry-After', async () => {
    let now = 1_000_000;
    const { w, call, json } = rig({ flood: new PeerFloodGuard(() => now) });
    const me = await caller(w);
    for (let i = 0; i < PEER_FLOOD.perMinute; i += 1) {
      now += 10;
      const response = await call('', { token: me.token });
      expect(response.status).toBe(200);
    }
    const refused = await call('/whoami', { token: me.token });
    expect(refused.status).toBe(429);
    expect(refused.headers.get(PEER_REPLY_HEADER)).toBe(me.reply);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(Number(refused.headers.get('retry-after'))).toBeLessThanOrEqual(60);
    expect((await refused.json()).error.code).toBe('rate_limited');
    // Real work is never counted or refused.
    const start = await call('/chats', {
      token: me.token,
      ...json({ request_id: 'r', text: 't' }),
    });
    expect(start.status).toBe(202);
    now += PEER_FLOOD.windowMs;
    expect((await call('/whoami', { token: me.token })).status).toBe(200);
  });
});
