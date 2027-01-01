import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, copyFile, mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { CliError, type Logger } from '../../types.js';
import { parseSums } from '../desktop-update.js';
import type { SourceBuild, SourceComponent, SourceRunner } from './types.js';
import { inspectSupplied } from './fork-tar.js';

const filePattern = /\.(?:tar\.gz|tgz|zip|AppImage)$/i;
const versionPattern = /^\d+\.\d+\.\d+$/;
const localPath = (source: string, cwd: string) =>
  source.startsWith('file://')
    ? fileURLToPath(source)
    : source.startsWith('~/')
      ? join(homedir(), source.slice(2))
      : resolve(cwd, source);

export async function isInstallFile(source: string, cwd: string): Promise<boolean> {
  if (/^https?:\/\//.test(source)) return filePattern.test(new URL(source).pathname);
  if (/^(?:ssh:\/\/|git@)/.test(source)) return false;
  try {
    return (await stat(localPath(source, cwd))).isFile();
  } catch {
    return filePattern.test(source);
  }
}

/** Inspect with tar/unzip, never by executing a caller-supplied binary. */
export async function prepareInstallFile(options: {
  source: string;
  component: SourceComponent;
  version?: string;
  cwd: string;
  outDir?: string;
  run: SourceRunner;
  logger: Logger;
}): Promise<SourceBuild> {
  const { source, component, run, logger } = options;
  logger.warn(
    'Installing a caller-supplied package. It is not verified as an official Puddle release; only install files you trust.',
  );
  const remote = /^https?:\/\//.test(source);
  const original = remote ? new URL(source).pathname : localPath(source, options.cwd);
  const name = basename(original);
  if (!filePattern.test(name))
    throw new CliError(
      'bad_arguments',
      'Use a packaged .tar.gz, .tgz, desktop .zip or .AppImage file',
    );
  const output = resolve(options.cwd, options.outDir ?? 'dist-release');
  await mkdir(output, { recursive: true });
  const directory = await mkdtemp(join(output, 'file-'));
  const archive = join(directory, name);
  if (remote) {
    logger.info('Downloading the caller-supplied package');
    const response = await fetch(source, { signal: AbortSignal.timeout(10 * 60_000) });
    if (!response.ok || !response.body)
      throw new CliError('not_installed', `Package download failed: HTTP ${response.status}`);
    let bytes = 0;
    await pipeline(
      Readable.fromWeb(response.body as unknown as NodeReadableStream<Uint8Array>),
      async function* (chunks) {
        for await (const chunk of chunks) {
          bytes += chunk.length;
          if (bytes > 2 * 1024 ** 3) throw new Error('Package download exceeds 2 GiB');
          yield chunk;
        }
      },
      createWriteStream(archive),
    );
  } else await copyFile(original, archive);
  const hash = createHash('sha256');
  await pipeline(createReadStream(archive), hash);
  const digest = hash.digest('hex');
  let hasSums = false;
  if (!remote) {
    try {
      await access(`${original}.sha256`);
      hasSums = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  if (hasSums) {
    const expected = parseSums(await readFile(`${original}.sha256`, 'utf8')).get(name);
    if (expected !== digest) throw new CliError('not_installed', `Checksum mismatch for ${name}`);
  } else
    logger.warn(
      'No publisher checksum supplied. Recording this file’s SHA-256 for staging and delivery.',
    );
  await writeFile(`${archive}.sha256`, `${digest}  ${name}\n`);
  const inspect = (command: string, args: string[]) =>
    inspectSupplied(run, command, args, { cwd: directory, capture: true, timeoutMs: 30_000 });
  let version: string | undefined;
  let cliKind: SourceBuild['cliKind'];
  if (component === 'desktop') {
    if (name.endsWith('.zip')) {
      const entries = (await inspect('unzip', ['-Z1', archive])).trim().split('\n');
      if (entries.some((entry) => entry.startsWith('/') || entry.split('/').includes('..')))
        throw new CliError('bad_arguments', 'Desktop ZIP contains unsafe paths');
      const plists = entries.filter((entry) => /^[^/]+\.app\/Contents\/Info\.plist$/.test(entry));
      if (plists.length !== 1)
        throw new CliError('bad_arguments', 'Desktop ZIP must contain one top-level app');
      const plist = await inspect('unzip', ['-p', archive, plists[0]!]);
      version = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(
        plist,
      )?.[1];
    } else if (name.endsWith('.AppImage')) {
      // AppImage metadata cannot be queried by launching the app during installation.
      version =
        /^(?:Puddle-|puddle-desktop-v)(\d+\.\d+\.\d+)(?:-(?:linux-)?(?:arm64|x64))?\.AppImage$/.exec(
          name,
        )?.[1] ?? options.version;
    } else throw new CliError('bad_arguments', 'Desktop installation needs a ZIP or AppImage');
  } else {
    if (!/\.(?:tar\.gz|tgz)$/.test(name))
      throw new CliError('bad_arguments', `${component} installation needs a tar archive`);
    const entries = (await inspect('tar', ['-tzf', archive])).trim().split('\n');
    if (entries.some((entry) => entry.startsWith('/') || entry.split('/').includes('..')))
      throw new CliError('bad_arguments', 'Archive contains unsafe paths');
    const normal = entries.map((entry) => ({ original: entry, name: entry.replace(/^\.\//, '') }));
    const versions = normal.filter((entry) => /^[^/]+\/VERSION$/.test(entry.name));
    if (versions.length === 1) {
      const root = versions[0]!.name.split('/')[0]!;
      if (normal.some((entry) => entry.name !== root && !entry.name.startsWith(`${root}/`)))
        throw new CliError('bad_arguments', 'Archive must contain one package tree');
      version = (await inspect('tar', ['-xOzf', archive, versions[0]!.original])).trim();
      if (component === 'cli') {
        const marker = normal.find((entry) => entry.name === `${root}/STANDALONE`);
        if (
          !marker ||
          (await inspect('tar', ['-xOzf', archive, marker.original])).trim() !== 'puddle-cli'
        )
          throw new CliError('bad_arguments', 'This is not a standalone CLI archive');
        cliKind = 'standalone';
      } else if (
        !normal.some((entry) => entry.name === `${root}/puddled`) ||
        !normal.some((entry) => entry.name === `${root}/puddler`)
      )
        throw new CliError('bad_arguments', 'This is not a Puddle host archive');
    } else if (component === 'cli' && versions.length === 0) {
      const manifests = normal.filter((entry) => /^[^/]+\/package\.json$/.test(entry.name));
      if (manifests.length !== 1)
        throw new CliError('bad_arguments', 'CLI package must contain one package manifest');
      const root = manifests[0]!.name.split('/')[0]!;
      if (normal.some((entry) => entry.name !== root && !entry.name.startsWith(`${root}/`)))
        throw new CliError('bad_arguments', 'Archive must contain one package tree');
      const pkg = JSON.parse(await inspect('tar', ['-xOzf', archive, manifests[0]!.original]));
      if (pkg.name !== '@puddle-code/cli')
        throw new CliError('bad_arguments', 'This is not a Puddle npm CLI package');
      version = pkg.version;
      cliKind = 'npm';
    }
  }
  if (typeof version !== 'string' || !versionPattern.test(version))
    throw new CliError(
      'bad_arguments',
      'Cannot determine the package version',
      'A renamed AppImage needs desktop@X.Y.Z; other packages must contain version metadata',
    );
  if (options.version && options.version !== version)
    throw new CliError(
      'bad_arguments',
      `Package version ${version} does not match requested ${options.version}`,
    );
  return {
    component,
    version,
    archive,
    directory,
    ...(cliKind ? { cliKind } : {}),
    ...(cliKind === 'npm' ? { npmArchive: archive } : {}),
  };
}
