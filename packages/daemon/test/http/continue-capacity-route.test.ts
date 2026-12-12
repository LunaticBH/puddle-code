import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { continueCapacitySchema, profileSettingsSchema, type Account } from '@puddle/shared';
import type { AgentAdapter, SubscriptionUsageRead } from '../../src/agents/adapter.js';
import { claudeUsageScopes } from '../../src/agents/claude-code/usage-scopes.js';
import { parseUsageOutput } from '../../src/agents/claude-code/usage-cli.js';
import { ApiError } from '../../src/http/errors.js';
import { continueCapacityRoutes } from '../../src/http/routes/continue-capacity.js';

/**
 * `GET /api/sessions/:id/continue-capacity` (28.71, K19). The adapter is a
 * stand-in that starts nothing: its kept `/usage` reading is fixed, and the
 * test checks whether the route asked it to refresh a stale one.
 */

let home: string;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'puddle-continue-capacity-'));
});
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

const B = ['Current session: 26% used', 'Current week (Fable): 100% used'];
const account = (id: number, label: string, change: Partial<Account> = {}) =>
  ({
    id,
    profile_id: 'p1',
    agent_type: 'stub',
    label,
    config_dir: join(home, label),
    logged_in: true,
    created_at: '2026-12-01T00:00:00.000Z',
    ...change,
  }) as Account;

function app(options: { fresh?: boolean } = {}) {
  const a = account(1, 'a');
  const b = account(2, 'b');
  const read = vi.fn(
    (_account: Account, _options: { refresh: boolean }): SubscriptionUsageRead => ({
      reading: {
        value: parseUsageOutput(B.join('\n'))!,
        capturedAt: Date.parse('2026-12-11T10:00:00.000Z'),
        checkedAt: Date.parse('2026-12-11T10:00:00.000Z'),
        failed: false,
        fresh: options.fresh ?? true,
        running: false,
      },
      settled: null,
    }),
  );
  const adapter = {
    id: 'stub',
    usageScopes: claudeUsageScopes,
    readSubscriptionUsage: read,
  } as unknown as AgentAdapter;
  const sessions = new Map([
    ['00000000-0000-4000-8000-000000000001', { model: 'haiku' }],
    ['00000000-0000-4000-8000-000000000002', { model: null }],
  ]);
  const routes = continueCapacityRoutes({
    service: {
      get: (id: string) => {
        const row = sessions.get(id);
        if (!row) throw ApiError.notFound('session', id);
        return {
          id,
          kind: 'agent',
          agent_type: 'stub',
          account_id: a.id,
          agent_model: row.model,
        } as never;
      },
    },
    accounts: {
      get: (id: number) => [a, b].find((row) => row.id === id)!,
      list: () => [a, b],
    },
    adapters: { get: () => adapter },
    profiles: { getSettings: () => profileSettingsSchema.parse({}) },
    paths: { profilesDir: join(home, 'profiles') },
  });
  const server = new Hono();
  server.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
      : c.json({ error: { code: 'internal', message: String(err) } }, 500),
  );
  server.route('/api/sessions', routes);
  return { server, read, a, b };
}

describe('continue capacity route', () => {
  it('answers each other account for the session model', async () => {
    const { server, b } = app();
    const reply = await server.request(
      '/api/sessions/00000000-0000-4000-8000-000000000001/continue-capacity',
    );
    expect(reply.status).toBe(200);
    expect(continueCapacitySchema.parse(await reply.json())).toEqual({
      model: 'Haiku',
      accounts: [{ account_id: b.id, remaining_percentage: 74 }],
    });
  });

  it('counts every window when the limit the chat shows names another model', async () => {
    const { server, b } = app();
    const reply = await server.request(
      '/api/sessions/00000000-0000-4000-8000-000000000001/continue-capacity?limit_model=Fable',
    );
    expect(await reply.json()).toEqual({
      model: null,
      accounts: [{ account_id: b.id, remaining_percentage: 0 }],
    });
  });

  it('reads through the usage reader, which refreshes a stale reading in the background', async () => {
    const { server, read, b } = app({ fresh: false });
    const reply = await server.request(
      '/api/sessions/00000000-0000-4000-8000-000000000002/continue-capacity',
    );
    // Stale windows are not counted: the capacity is unknown until the refresh lands.
    expect(await reply.json()).toEqual({
      model: null,
      accounts: [{ account_id: b.id, remaining_percentage: null }],
    });
    expect(read).toHaveBeenCalledWith(b, { refresh: true });
  });

  it('refuses an unknown query key or a model that is not a plain name, and an unknown session', async () => {
    const { server } = app();
    const base = '/api/sessions/00000000-0000-4000-8000-000000000001/continue-capacity';
    for (const query of ['?model=Fable', '?limit_model=%3Cb%3E', '?limit_model=a&limit_model=b'])
      expect((await server.request(base + query)).status).toBe(400);
    expect(
      (await server.request('/api/sessions/00000000-0000-4000-8000-000000000009/continue-capacity'))
        .status,
    ).toBe(404);
  });
});
