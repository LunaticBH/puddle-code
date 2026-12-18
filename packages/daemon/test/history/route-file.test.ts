import { randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { lstat, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { renameWithRetry } from '@puddle/shared/node/platform';
import { afterEach, expect, it } from 'vitest';
import {
  HISTORY_ROUTE_FILE,
  HISTORY_ROUTE_MAX_BYTES,
  HISTORY_ROUTE_TEMPORARY,
  historyRoutePath,
  historyRouteSchema,
  historyRouteUrl,
  removeHistoryRoute,
  writeHistoryRoute,
  type HistoryRoute,
  type RouteFileOps,
} from '../../src/history/route-file.js';

/** The history route file (memory and history M12a, brief section 4). Synthetic tokens only. */
const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function home(): string {
  const directory = mkdtempSync(join(tmpdir(), 'puddle-history-route-'));
  homes.push(directory);
  return directory;
}

/** A home with a private `runtimes/<id>/` folder, as `runtimeDirectory` makes it. */
function runtimeHome(): { home: string; id: string; folder: string; target: string } {
  const root = home();
  const id = randomUUID();
  mkdirSync(join(root, 'runtimes'), { mode: 0o700 });
  const folder = join(root, 'runtimes', id);
  mkdirSync(folder, { mode: 0o700 });
  return { home: root, id, folder, target: join(folder, HISTORY_ROUTE_FILE) };
}

const route = (port = 7434): HistoryRoute => ({
  version: 1,
  url: historyRouteUrl(port),
  token: `ph_${randomBytes(32).toString('hex')}`,
  reply: `phr_${randomBytes(32).toString('hex')}`,
});

const current = { current: () => true };

function ops(overrides: Partial<RouteFileOps>): RouteFileOps {
  return { lstat, open, rm, rename: renameWithRetry, ...overrides };
}

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`synthetic ${code}`), { code });
}

it('places the file in the runtime folder, the parent of helpers, and creates nothing', () => {
  const root = home();
  const id = randomUUID();
  const path = historyRoutePath(root, id);
  expect(path).toBe(join(root, 'runtimes', id, 'history-route.json'));
  expect(dirname(path)).toBe(dirname(join(root, 'runtimes', id, 'helpers')));
  expect(existsSync(join(root, 'runtimes'))).toBe(false);
  for (const bad of ['', '..', 'not-a-uuid', `${id}/..`, id.toUpperCase().replace(/-/g, '')])
    expect(() => historyRoutePath(root, bad)).toThrow();
});

it('writes the port in plain decimal and refuses a port out of range', () => {
  expect(historyRouteUrl(1)).toBe('http://127.0.0.1:1');
  expect(historyRouteUrl(7434)).toBe('http://127.0.0.1:7434');
  expect(historyRouteUrl(65_535)).toBe('http://127.0.0.1:65535');
  for (const port of [0, -1, 65_536, 1.5, Number.NaN, Number.POSITIVE_INFINITY])
    expect(() => historyRouteUrl(port)).toThrow();
});

it('accepts only the four keys with their exact shapes', () => {
  const good = route();
  expect(historyRouteSchema.parse(good)).toEqual(good);
  for (const bad of [
    { ...good, extra: true },
    { ...good, version: 2 },
    { ...good, url: 'http://localhost:7434' },
    { ...good, url: 'http://127.0.0.1:7434/' },
    { ...good, token: good.reply },
    { ...good, reply: good.token },
    { ...good, token: good.token.toUpperCase() },
  ])
    expect(historyRouteSchema.safeParse(bad).success).toBe(false);
});

it('writes exactly one JSON line with its keys in order, private where modes exist', async () => {
  const f = runtimeHome();
  const value = route(40_123);
  expect(await writeHistoryRoute(f.home, f.id, value, current)).toBe('written');
  const text = readFileSync(f.target, 'utf8');
  expect(text).toBe(
    `{"version":1,"url":"http://127.0.0.1:40123","token":"${value.token}","reply":"${value.reply}"}\n`,
  );
  expect(Buffer.byteLength(text)).toBeLessThan(HISTORY_ROUTE_MAX_BYTES);
  expect(historyRouteSchema.parse(JSON.parse(text))).toEqual(value);
  expect(existsSync(join(f.folder, HISTORY_ROUTE_TEMPORARY))).toBe(false);
  if (process.platform !== 'win32') expect(statSync(f.target).mode & 0o777).toBe(0o600);
});

it('replaces an earlier route and a leftover temporary file', async () => {
  const f = runtimeHome();
  await writeHistoryRoute(f.home, f.id, route(), current);
  writeFileSync(join(f.folder, HISTORY_ROUTE_TEMPORARY), 'left by a crash', { mode: 0o600 });
  const next = route(9000);
  expect(await writeHistoryRoute(f.home, f.id, next, current)).toBe('written');
  expect(JSON.parse(readFileSync(f.target, 'utf8'))).toEqual(next);
  expect(existsSync(join(f.folder, HISTORY_ROUTE_TEMPORARY))).toBe(false);
});

it('never creates a missing runtimes or runtime folder', async () => {
  const bare = home();
  const id = randomUUID();
  expect(await writeHistoryRoute(bare, id, route(), current)).toBe('failed');
  expect(existsSync(join(bare, 'runtimes'))).toBe(false);
  mkdirSync(join(bare, 'runtimes'), { mode: 0o700 });
  expect(await writeHistoryRoute(bare, id, route(), current)).toBe('failed');
  expect(existsSync(join(bare, 'runtimes', id))).toBe(false);
});

it('checks the home itself before each write and refuses a home reached through a link', async () => {
  const f = runtimeHome();
  const { symlinkSync } = await import('node:fs');
  const linked = join(home(), 'linked-home');
  // A junction on Windows needs no privilege; a symbolic link elsewhere.
  symlinkSync(f.home, linked, process.platform === 'win32' ? 'junction' : 'dir');
  expect(await writeHistoryRoute(linked, f.id, route(), current)).toBe('failed');
  expect(existsSync(f.target)).toBe(false);
  expect(existsSync(join(f.folder, HISTORY_ROUTE_TEMPORARY))).toBe(false);
});

it.skipIf(process.platform === 'win32')(
  // Windows has no mode bits to widen: privatePath checks links and types there,
  // and the case above covers the home's link check.
  'refuses a home whose mode was widened after start',
  async () => {
    const f = runtimeHome();
    const { chmodSync } = await import('node:fs');
    chmodSync(f.home, 0o755);
    expect(await writeHistoryRoute(f.home, f.id, route(), current)).toBe('failed');
    expect(existsSync(f.target)).toBe(false);
    chmodSync(f.home, 0o700);
    expect(await writeHistoryRoute(f.home, f.id, route(), current)).toBe('written');
  },
);

it('refuses a route that does not match its schema and an invalid runtime id', async () => {
  const f = runtimeHome();
  const bad = { ...route(), token: 'ph_short' };
  expect(await writeHistoryRoute(f.home, f.id, bad, current)).toBe('failed');
  expect(await writeHistoryRoute(f.home, 'not-a-uuid', route(), current)).toBe('failed');
  expect(existsSync(f.target)).toBe(false);
});

it('touches nothing when the target is not a regular file', async () => {
  const f = runtimeHome();
  mkdirSync(f.target);
  expect(await writeHistoryRoute(f.home, f.id, route(), current)).toBe('failed');
  expect(statSync(f.target).isDirectory()).toBe(true);
  expect(existsSync(join(f.folder, HISTORY_ROUTE_TEMPORARY))).toBe(false);
});

it.skipIf(process.platform === 'win32')(
  // Creating a symbolic link on Windows needs a privilege a test must not ask for;
  // the folder case above covers "not a regular file" there.
  'touches nothing when the target is a symbolic link',
  async () => {
    const f = runtimeHome();
    const { symlinkSync } = await import('node:fs');
    const elsewhere = join(f.home, 'elsewhere');
    writeFileSync(elsewhere, 'kept');
    symlinkSync(elsewhere, f.target);
    expect(await writeHistoryRoute(f.home, f.id, route(), current)).toBe('failed');
    expect(readFileSync(elsewhere, 'utf8')).toBe('kept');
  },
);

it('answers stale, with no temporary file left, when the write is no longer current', async () => {
  const f = runtimeHome();
  const first = route();
  await writeHistoryRoute(f.home, f.id, first, current);
  expect(await writeHistoryRoute(f.home, f.id, route(), { current: () => false })).toBe('stale');
  expect(JSON.parse(readFileSync(f.target, 'utf8'))).toEqual(first);
  expect(existsSync(join(f.folder, HISTORY_ROUTE_TEMPORARY))).toBe(false);
});

it('removes the temporary file and keeps the old route when the rename fails', async () => {
  const f = runtimeHome();
  const first = route();
  await writeHistoryRoute(f.home, f.id, first, current);
  const files = ops({ rename: () => Promise.reject(errno('EPERM')) });
  expect(await writeHistoryRoute(f.home, f.id, route(), { ...current, files })).toBe('failed');
  expect(JSON.parse(readFileSync(f.target, 'utf8'))).toEqual(first);
  expect(existsSync(join(f.folder, HISTORY_ROUTE_TEMPORARY))).toBe(false);
});

it('fails without throwing when lstat, open or the leftover removal fail', async () => {
  const f = runtimeHome();
  for (const files of [
    ops({ lstat: () => Promise.reject(errno('EACCES')) }),
    ops({ open: () => Promise.reject(errno('EEXIST')) }),
    ops({ rm: () => Promise.reject(errno('EBUSY')) }),
  ])
    expect(await writeHistoryRoute(f.home, f.id, route(), { ...current, files })).toBe('failed');
  expect(existsSync(f.target)).toBe(false);
});

it('renames through the platform it is given', async () => {
  const f = runtimeHome();
  const seen: Array<NodeJS.Platform | undefined> = [];
  const files = ops({
    rename: (from, to, platform) => {
      seen.push(platform);
      return renameWithRetry(from, to);
    },
  });
  await writeHistoryRoute(f.home, f.id, route(), { ...current, files, platform: 'win32' });
  await writeHistoryRoute(f.home, f.id, route(), { ...current, files });
  expect(seen).toEqual(['win32', process.platform]);
});

it('removes the route and its temporary file, and reports absence without creating folders', async () => {
  const f = runtimeHome();
  await writeHistoryRoute(f.home, f.id, route(), current);
  writeFileSync(join(f.folder, HISTORY_ROUTE_TEMPORARY), 'leftover');
  expect(await removeHistoryRoute(f.home, f.id)).toBe('removed');
  expect(existsSync(f.target)).toBe(false);
  expect(existsSync(join(f.folder, HISTORY_ROUTE_TEMPORARY))).toBe(false);
  expect(await removeHistoryRoute(f.home, f.id)).toBe('absent');
  const bare = home();
  const id = randomUUID();
  expect(await removeHistoryRoute(bare, id)).toBe('absent');
  expect(existsSync(join(bare, 'runtimes'))).toBe(false);
  expect(await removeHistoryRoute(bare, 'not-a-uuid')).toBe('failed');
});

it('reports a removal error other than absence as failed, without throwing', async () => {
  const f = runtimeHome();
  await writeHistoryRoute(f.home, f.id, route(), current);
  const files = ops({ rm: () => Promise.reject(errno('EPERM')) });
  expect(await removeHistoryRoute(f.home, f.id, files)).toBe('failed');
  expect(existsSync(f.target)).toBe(true);
});
