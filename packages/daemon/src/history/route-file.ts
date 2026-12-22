import { lstat, open, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { runtimeIdentitySchema } from '@puddle/shared';
import { privatePath } from '@puddle/shared/node';
import { renameWithRetry } from '@puddle/shared/node/platform';
import { HISTORY_REPLY_PATTERN, HISTORY_TOKEN_PATTERN } from '../security/history-token.js';

/**
 * The history route file (memory and history M12a): one line in
 * `runtimes/<runtime id>/` telling that runtime's agent where and how to search
 * past chats. It is host storage, not a wire shape. The search script that M13
 * adds reads it and depends on three facts tested here: it sits in the runtime
 * folder (the parent of `helpers/`), its content is exactly
 * `JSON.stringify(route) + '\n'` with these four keys, and the port is written
 * in plain decimal. Change none of them without changing that script.
 */
export const HISTORY_ROUTE_FILE = 'history-route.json';
export const HISTORY_ROUTE_TEMPORARY = 'history-route.json.tmp';
export const HISTORY_ROUTE_MAX_BYTES = 4096;

export const historyRouteSchema = z.strictObject({
  version: z.literal(1),
  url: z.string().regex(/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/),
  token: z.string().regex(HISTORY_TOKEN_PATTERN),
  reply: z.string().regex(HISTORY_REPLY_PATTERN),
});
export type HistoryRoute = z.infer<typeof historyRouteSchema>;

/** The file's path. It validates the id as `runtimeDirectory` does and creates nothing. */
export function historyRoutePath(home: string, runtimeId: string): string {
  return routeFilePath(home, runtimeId, HISTORY_ROUTE_FILE);
}

/** A route file's path in the runtime folder. It validates the id and creates nothing. */
export function routeFilePath(home: string, runtimeId: string, name: string): string {
  runtimeIdentitySchema.shape.runtime_id.parse(runtimeId);
  return join(home, 'runtimes', runtimeId, name);
}

export function historyRouteUrl(port: number): string {
  if (!Number.isInteger(port) || port < 1 || port > 65_535)
    throw new Error('History route port must be an integer from 1 to 65535');
  return `http://127.0.0.1:${port}`;
}

/** The file operations the route file uses; tests inject failures through them. */
export interface RouteFileOps {
  lstat: typeof lstat;
  open: typeof open;
  rm: typeof rm;
  rename: typeof renameWithRetry;
}

const defaults: RouteFileOps = { lstat, open, rm, rename: renameWithRetry };

/**
 * Writes the route through a fixed temporary file in the runtime folder and a
 * rename. Writes for one runtime are serial, so the temporary name is fixed.
 * It never creates a folder (a missing one was retired or purged) and never
 * throws.
 */
export async function writeHistoryRoute(
  home: string,
  runtimeId: string,
  route: HistoryRoute,
  options: { current(): boolean; files?: RouteFileOps; platform?: NodeJS.Platform },
): Promise<'written' | 'stale' | 'failed'> {
  if (!historyRouteSchema.safeParse(route).success) return 'failed';
  return writeRouteFile(home, runtimeId, HISTORY_ROUTE_FILE, route, options);
}

/**
 * The private write both route files share (history M12a, peer agents X10):
 * `JSON.stringify(route) + '\n'` at most 4096 bytes, through `<name>.tmp` in
 * the runtime folder and a rename, after checking the home and both folders
 * below it are private folders and never links. It never creates a folder and
 * never throws. The caller validates the route's shape first.
 */
export async function writeRouteFile(
  home: string,
  runtimeId: string,
  name: string,
  route: unknown,
  options: { current(): boolean; files?: RouteFileOps; platform?: NodeJS.Platform },
): Promise<'written' | 'stale' | 'failed'> {
  const files = options.files ?? defaults;
  let target: string;
  let content: string;
  try {
    target = routeFilePath(home, runtimeId, name);
    content = `${JSON.stringify(route)}\n`;
    if (Buffer.byteLength(content) > HISTORY_ROUTE_MAX_BYTES) return 'failed';
    // The home and both folders below it, each a private folder and never a
    // link, checked before every write (SPEC §2).
    privatePath(home, true);
    privatePath(join(home, 'runtimes'), true);
    privatePath(dirname(target), true);
  } catch {
    return 'failed';
  }
  try {
    const existing = await files.lstat(target);
    if (!existing.isFile()) return 'failed';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return 'failed';
  }
  const tmp = join(dirname(target), `${name}.tmp`);
  try {
    await files.rm(tmp, { force: true });
    const handle = await files.open(tmp, 'wx', 0o600);
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (!options.current()) {
      await files.rm(tmp, { force: true }).catch(() => undefined);
      return 'stale';
    }
    await files.rename(tmp, target, options.platform ?? process.platform);
    return 'written';
  } catch {
    await files.rm(tmp, { force: true }).catch(() => undefined);
    return 'failed';
  }
}

/** Removes the route and any temporary file beside it. It never creates a folder and never throws. */
export function removeHistoryRoute(
  home: string,
  runtimeId: string,
  files: RouteFileOps = defaults,
): Promise<'removed' | 'absent' | 'failed'> {
  return removeRouteFile(home, runtimeId, HISTORY_ROUTE_FILE, files);
}

/** Removes the route file `name` and its temporary file. It never creates a folder and never throws. */
export async function removeRouteFile(
  home: string,
  runtimeId: string,
  name: string,
  files: RouteFileOps = defaults,
): Promise<'removed' | 'absent' | 'failed'> {
  let target: string;
  try {
    target = routeFilePath(home, runtimeId, name);
  } catch {
    return 'failed';
  }
  let result: 'removed' | 'absent' | 'failed';
  try {
    await files.rm(target, { force: false });
    result = 'removed';
  } catch (error) {
    result = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'failed';
  }
  try {
    await files.rm(join(dirname(target), `${name}.tmp`), { force: true });
  } catch {
    // The route itself decides the result; a temporary file is removed by the next write.
  }
  return result;
}
