import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
import { ProfileSharedConfig } from '../../src/agents/accounts/shared-config.js';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { KeyedMutex } from '../../src/git/mutex.js';
import { ApiError, apiErrorBody } from '../../src/http/errors.js';
import { profileRoutes } from '../../src/http/routes/profiles.js';
import { fakeAdapter, fixture } from '../helpers/daemon-fixtures.js';

/**
 * Upstream's command-flags route (application 28.37) also asks the adapter
 * (upstream merge plan 4.1): Codex options a remote resume refuses (K25) and
 * Antigravity's managed flags, which the shared list does not hold, are
 * refused before anything is stored.
 */
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function setup() {
  const adapter: AgentAdapter = {
    ...fakeAdapter(),
    commandFlagIssue: (args) => (args.includes('--owned') ? 'Puddle manages --owned.' : undefined),
  };
  const f = fixture({ adapter });
  cleanups.push(() => {
    f.service.beginShutdown();
    f.onboarding.dispose();
  });
  const app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json(apiErrorBody(err), err.status as 400)
      : c.json({ error: { code: 'internal', message: String(err) } }, 500),
  );
  app.route(
    '/api/profiles',
    profileRoutes({
      ...f.stores,
      ...f,
      sharedConfig: new ProfileSharedConfig({
        ...f.stores,
        adapters: f.adapters,
        paths: f.paths,
        mutex: new KeyedMutex(),
      }),
    }),
  );
  const url = (scope: string | number) =>
    `/api/profiles/${f.ids.profile}/agents/fake/command-flags/${scope}`;
  const put = (scope: string | number, flags: string) =>
    app.request(url(scope), {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ flags }),
    });
  return { f, app, url, put };
}

describe('command flags the adapter refuses', () => {
  it('refuses them for either scope and stores nothing', async () => {
    const { f, app, url, put } = setup();
    for (const scope of ['default', f.ids.account] as const) {
      const response = await put(scope, '--verbose --owned');
      expect(response.status).toBe(400);
      const body = (await response.json()) as { error: { code: string; message: string } };
      expect(body.error).toMatchObject({ code: 'invalid_request' });
      expect(body.error.message).toMatch(/Puddle manages --owned/);
      expect(await (await app.request(url(scope))).json()).toEqual({ flags: '' });
    }
  });

  it('stores flags the adapter accepts', async () => {
    const { f, app, url, put } = setup();
    expect((await put(f.ids.account, '--verbose')).status).toBe(200);
    expect(await (await app.request(url(f.ids.account))).json()).toEqual({ flags: '--verbose' });
  });
});
