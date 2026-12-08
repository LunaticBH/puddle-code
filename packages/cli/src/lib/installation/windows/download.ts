import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, readFileSync } from 'node:fs';
import * as http from 'node:http';
import { basename, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { CliError, type Logger } from '../../types.js';
import { parseSums } from '../desktop-update.js';
import { hostArchiveName, releaseAssetUrl } from '../releases.js';

/**
 * Fetching and checking a Windows host archive (stage 4 plan, S4-9; the
 * fork's windows-install.ts download and verification, `1dea67c4`). As in
 * install.sh, the archive and its checksums are taken into one private
 * staging directory first, and verification, extraction and the receipt all
 * read that one snapshot.
 */

/** Where an archive came from, and whether its checksum was checked. */
export interface StagedArchive {
  /** The archive's copy inside the staging directory. */
  path: string;
  /** The release file name (`puddled-v<V>-win32-<arch>.zip`). */
  name: string;
  checksumVerified: boolean;
}

export interface DownloadOptions {
  slug: string;
  version: string;
  arch: string;
  /** The private staging directory the files are written into. */
  work: string;
  fetch: typeof fetch;
  logger: Logger;
  env?: NodeJS.ProcessEnv;
  /** The whole download's bound; 30 minutes by default. */
  timeoutMs?: number;
  /** How long the connection may send nothing; 60 s by default. */
  idleMs?: number;
}

const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;
const DOWNLOAD_IDLE_MS = 60_000;

/** Why a bounded download was abandoned; reported through downloadFailure. */
class DownloadExpired extends Error {}

/**
 * Fetch the release zip and SHA256SUMS into `work`, refusing any mismatch.
 * The download runs under the install lock, so it is bounded twice: a
 * deadline for the whole transfer, and an idle bound that restarts on every
 * chunk, so a connection that accepts and never sends cannot hold the lock.
 */
export async function downloadWindowsArchive(opts: DownloadOptions): Promise<StagedArchive> {
  const name = hostArchiveName(opts.version, 'win32', opts.arch);
  const url = releaseAssetUrl(opts.slug, opts.version, name);
  const path = join(opts.work, name);
  opts.logger.info(`fetching ${url}`);
  const bound = downloadBound(
    opts.timeoutMs ?? DOWNLOAD_TIMEOUT_MS,
    opts.idleMs ?? DOWNLOAD_IDLE_MS,
  );
  const { signal } = bound;
  try {
    await withEnvironmentProxy(opts.env ?? process.env, async () => {
      const response = await opts.fetch(url, { headers: { 'user-agent': 'puddle-cli' }, signal });
      if (!response.ok || response.body === null)
        throw new CliError('not_installed', `download failed (HTTP ${response.status})`);
      await pipeline(
        Readable.fromWeb(response.body as unknown as NodeReadableStream<Uint8Array>),
        bound.progress(),
        createWriteStream(path, { flags: 'wx', mode: 0o600 }),
        { signal },
      );
      bound.touch();
      const sums = await opts.fetch(releaseAssetUrl(opts.slug, opts.version, 'SHA256SUMS'), {
        headers: { 'user-agent': 'puddle-cli' },
        signal,
      });
      if (!sums.ok)
        throw new CliError('not_installed', `checksums download failed (HTTP ${sums.status})`);
      const expected = parseSums(await sums.text()).get(name);
      if (expected === undefined || expected !== (await sha256File(path)))
        throw new CliError('not_installed', `checksum mismatch for ${name}`);
    });
  } catch (err) {
    throw downloadFailure(signal.aborted ? signal.reason : err, opts.arch);
  } finally {
    bound.dispose();
  }
  return { path, name, checksumVerified: true };
}

interface DownloadBound {
  signal: AbortSignal;
  /** A pass-through stage that restarts the idle bound on every chunk. */
  progress(): Transform;
  touch(): void;
  dispose(): void;
}

function downloadBound(totalMs: number, idleMs: number): DownloadBound {
  const controller = new AbortController();
  const expire = (message: string) => () => controller.abort(new DownloadExpired(message));
  const idleMessage = `nothing was received for ${Math.ceil(idleMs / 1000)} s`;
  const total = setTimeout(
    expire(`it did not complete within ${Math.ceil(totalMs / 1000)} s`),
    totalMs,
  );
  let idle = setTimeout(expire(idleMessage), idleMs);
  const touch = () => {
    clearTimeout(idle);
    if (!controller.signal.aborted) idle = setTimeout(expire(idleMessage), idleMs);
  };
  return {
    signal: controller.signal,
    touch,
    progress: () =>
      new Transform({
        transform(chunk, _encoding, done) {
          touch();
          done(null, chunk);
        },
      }),
    dispose: () => {
      clearTimeout(total);
      clearTimeout(idle);
    },
  };
}

/** The staged copy of a local `--tarball`, whatever the user named the file. */
export const LOCAL_ARCHIVE_NAME = 'archive.zip';

/**
 * Take a local `--tarball` zip into `work`, then check it against
 * `<zip>.sha256` when one sits beside it (install.sh's `--sums`). Without one
 * the install goes on with `checksum_verified: false`, as install.sh does.
 */
export async function stageLocalArchive(
  archive: string,
  work: string,
  logger: Logger,
  copy: (from: string, to: string) => Promise<void>,
): Promise<StagedArchive> {
  const name = basename(archive);
  // tar.exe reads its arguments in the ANSI code page, so the copy gets a
  // fixed ASCII name; the user's file name only finds its .sha256 entry.
  const path = join(work, LOCAL_ARCHIVE_NAME);
  await copy(archive, path);
  const sums = `${archive}.sha256`;
  if (!existsSync(sums)) {
    logger.info('warning: --tarball without a .sha256 — checksum verification skipped');
    return { path, name, checksumVerified: false };
  }
  const expected = parseSums(readFileSync(sums, 'utf8')).get(name);
  if (expected === undefined || expected !== (await sha256File(path)))
    throw new CliError('not_installed', `checksum mismatch for ${archive}`);
  return { path, name, checksumVerified: true };
}

export function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  return pipeline(createReadStream(file), hash).then(() => hash.digest('hex'));
}

/**
 * Offline, refused or cut short, fetch rejects with no status at all. Such a
 * download is as unusable as an HTTP error, and is reported the same way.
 */
function downloadFailure(err: unknown, arch: string): CliError {
  if (err instanceof CliError) return err;
  if (err instanceof DownloadExpired)
    return new CliError(
      'not_installed',
      `download abandoned: ${err.message}`,
      `check the network connection, or pass --tarball <path> (a puddled-v<version>-win32-${arch}.zip)`,
    );
  const reason = err instanceof Error ? err.message : String(err);
  const cause = err instanceof Error && err.cause instanceof Error ? ` (${err.cause.message})` : '';
  return new CliError(
    'not_installed',
    `download failed: ${reason}${cause}`,
    `check the network connection, or pass --tarball <path> (a puddled-v<version>-win32-${arch}.zip)`,
  );
}

/**
 * fetch honours HTTPS_PROXY, HTTP_PROXY and NO_PROXY only once asked to, as
 * curl did for install.sh. A Node without the switch downloads directly.
 */
export async function withEnvironmentProxy<T>(
  env: NodeJS.ProcessEnv,
  run: () => Promise<T>,
): Promise<T> {
  const configure = (
    http as unknown as { setGlobalProxyFromEnv?: (env?: NodeJS.ProcessEnv) => () => void }
  ).setGlobalProxyFromEnv;
  const proxied = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'].some(
    (name) => (env[name] ?? '') !== '',
  );
  const restore = proxied && configure ? configure(env) : undefined;
  try {
    return await run();
  } finally {
    restore?.();
  }
}
