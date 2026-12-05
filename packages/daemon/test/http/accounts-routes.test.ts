import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountSchema, type Account } from '@puddle/shared';
import { ApiError } from '../../src/http/errors.js';
import { accountRoutes } from '../../src/http/routes/accounts.js';
import { ConversationCatalogue } from '../../src/sessions/conversation-catalogue.js';
import { fixture, type Fixture } from '../helpers/daemon-fixtures.js';

/**
 * An account's config directory holds its agent login, settings and
 * conversation links (SPEC §2: every account gets a fresh, puddle-owned
 * directory). Creating an account must never write into, adopt, or clean up a
 * directory that belongs to another account.
 */

let fx: Fixture;
let app: Hono;
let catalogue: ConversationCatalogue;

beforeAll(() => {
  fx = fixture();
  catalogue = new ConversationCatalogue({
    ...fx.stores,
    adapters: fx.adapters,
    worktrees: fx.worktrees,
  });
  app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
      : c.json({ error: { code: 'internal', message: String(err) } }, 500),
  );
  app.route('/api/accounts', accountRoutes({ ...fx.stores, ...fx, catalogue }));
});

afterAll(async () => {
  await catalogue.dispose();
});

function request(method: string, path: string, body: unknown) {
  return app.request(`/api/accounts${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function create(label: string, extra: Record<string, unknown> = {}): Promise<Response> {
  return request('POST', '', { profile_id: fx.ids.profile, agent_type: 'fake', label, ...extra });
}

async function created(label: string): Promise<Account> {
  const response = await create(label);
  expect(response.status).toBe(201);
  return accountSchema.parse(await response.json());
}

describe('account config directories', () => {
  it('refuses a duplicate label without touching the existing account directory', async () => {
    const work = await created('work');
    const marker = join(work.config_dir, 'creds.json');
    writeFileSync(marker, 'work login');

    const duplicate = await create('work');
    expect(duplicate.status).toBe(409);
    expect(((await duplicate.json()) as { error: { code: string } }).error.code).toBe(
      'account_exists',
    );
    // The 409 must not clean up a directory this request did not create.
    expect(readFileSync(marker, 'utf8')).toBe('work login');

    // An import under the same label must not copy over the existing login either.
    const source = mkdtempSync(join(tmpdir(), 'puddle-import-source-'));
    writeFileSync(join(source, 'creds.json'), 'imported login');
    const imported = await create('work', { import_dir: source });
    expect(imported.status).toBe(409);
    expect(readFileSync(marker, 'utf8')).toBe('work login');
    expect(fx.stores.accounts.get(work.id).config_dir).toBe(work.config_dir);
  });

  it('gives a new account its own directory when a renamed account kept the old one', async () => {
    const first = await created('shared-name');
    const marker = join(first.config_dir, 'creds.json');
    writeFileSync(marker, 'first login');
    const renamed = await request('PATCH', `/${first.id}`, { label: 'renamed-away' });
    expect(renamed.status).toBe(200);
    // A rename moves only the label; the directory stays put.
    expect(accountSchema.parse(await renamed.json()).config_dir).toBe(first.config_dir);

    const second = await created('shared-name');
    expect(second.label).toBe('shared-name');
    expect(resolve(second.config_dir)).not.toBe(resolve(first.config_dir));
    expect(readFileSync(marker, 'utf8')).toBe('first login');

    // Every account in the profile still owns a distinct directory.
    const dirs = fx.stores.accounts.list(fx.ids.profile).map((a) => resolve(a.config_dir));
    expect(new Set(dirs).size).toBe(dirs.length);
  });
});
