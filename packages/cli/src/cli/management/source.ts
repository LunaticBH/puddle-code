import { spawn } from 'node:child_process';
import { delimiter, dirname } from 'node:path';
import { buildAllSources, buildSource } from '../../lib/installation/source/build.js';
import type { SourceBuild, SourceRunner } from '../../lib/installation/source/types.js';
import {
  standaloneInstallation,
  upgradeStandaloneCli,
} from '../../lib/installation/standalone-cli.js';
import { openHostTransport } from '../../lib/transport/open.js';
import { CliError, type Logger } from '../../lib/types.js';
import { repoSlug } from '../../lib/version.js';
import { runInstall } from '../manage.js';
import type { SourceCommand } from './source-args.js';
import { installSourceDesktop } from './source-desktop.js';
import { isInstallFile, prepareInstallFile } from '../../lib/installation/source/file.js';

/** Build subprocesses belong to the shell, never to a daemon or runtime owner. */
export const runSourceCommand: SourceRunner = (command, args, options) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: {
        ...process.env,
        // Standalone installs carry Node even when the user's PATH does not.
        PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ''}`,
        ELECTRON_SKIP_BINARY_DOWNLOAD: '1',
        PUDDLE_REPO_SLUG: process.env.PUDDLE_REPO_SLUG ?? repoSlug() ?? 'PerceptronV/puddle-code',
      },
      stdio: ['inherit', options.capture ? 'pipe' : 'inherit', 'pipe'],
      windowsHide: true,
      ...(options.timeoutMs ? { timeout: options.timeoutMs, killSignal: 'SIGKILL' as const } : {}),
    });
    let output = '',
      errors = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      if (output.length > 1024 * 1024) {
        child.kill('SIGKILL');
        reject(new CliError('not_installed', `${command} returned too much metadata`));
        output = '';
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      errors = (errors + chunk.toString()).slice(-16 * 1024);
      if (!options.capture) process.stderr.write(chunk);
    });
    child.once('error', (error) =>
      reject(
        new CliError(
          'not_installed',
          `Cannot run ${command}: ${error.message}`,
          'Source builds need pnpm, Git and native build tools on PATH',
        ),
      ),
    );
    child.once('close', (code, signal) => {
      if (code === 0) resolve(output);
      else
        reject(
          new CliError('not_installed', `${command} failed (${signal ?? code}): ${errors.trim()}`),
        );
    });
  });

export async function runSource(command: SourceCommand, logger: Logger): Promise<number> {
  const client = command.what === 'cli' || command.what === 'all';
  // Inspect the running installation before a checkout build can replace its dist.
  const standalone = client && command.action === 'install' ? standaloneInstallation() : null;
  if (command.what === 'all') {
    if (await isInstallFile(command.source, process.cwd()))
      throw new CliError('bad_arguments', 'A packaged file needs an explicit component');
    const builds = await buildAllSources({
      ...command,
      cwd: process.cwd(),
      node: process.execPath,
      platform: process.platform,
      arch: process.arch,
      run: runSourceCommand,
      logger,
    });
    if (command.action === 'build') {
      logger.info('All components built; no installation was changed.');
      return 0;
    }
    for (const built of builds) {
      logger.info(`Installing ${built.component} from ${built.archive}`);
      const code = await installBuiltSource(built, undefined, standalone, logger);
      if (code !== 0) return code;
    }
    return 0;
  }
  const file = command.action === 'install' && (await isInstallFile(command.source, process.cwd()));
  if (command.version && !file)
    throw new CliError(
      'bad_arguments',
      '@version is only needed for a packaged file; source builds use their package version',
    );
  if (file && command.ref)
    throw new CliError('bad_arguments', '--ref selects Git source, not a packaged file');
  if (command.host && !file) {
    const transport = await openHostTransport(command.host);
    try {
      const result = await transport.exec('uname -sm', { timeoutMs: 15_000 });
      const expected = `${process.platform === 'darwin' ? 'Darwin' : 'Linux'} ${process.arch === 'x64' ? 'x86_64' : 'arm64'}`;
      const actual = result.stdout.trim().replace(/aarch64$/, 'arm64');
      if (result.code !== 0 || actual !== expected)
        throw new CliError(
          'unsupported_platform',
          `Host platform ${actual || 'unknown'} differs from build platform ${expected}`,
          'Run the source install on that host; native archives cannot be cross-compiled',
        );
    } finally {
      transport.dispose();
    }
  }
  const built = file
    ? await prepareInstallFile({
        source: command.source,
        component: command.what,
        version: command.version,
        cwd: process.cwd(),
        outDir: command.outDir,
        run: runSourceCommand,
        logger,
      })
    : await buildSource({
        component: command.what,
        source: command.source,
        ref: command.ref,
        outDir: command.outDir,
        cwd: process.cwd(),
        node: process.execPath,
        platform: process.platform,
        arch: process.arch,
        run: runSourceCommand,
        logger,
      });
  if (command.action === 'build') {
    logger.info('Build complete; no installation was changed.');
    return 0;
  }
  return installBuiltSource(built, command.host, standalone, logger);
}

async function installBuiltSource(
  built: SourceBuild,
  host: string | undefined,
  standalone: ReturnType<typeof standaloneInstallation>,
  logger: Logger,
): Promise<number> {
  if (built.component === 'desktop') return installSourceDesktop(built, logger);
  if (built.component === 'cli') {
    if (standalone && built.cliKind === 'npm')
      throw new CliError(
        'bad_arguments',
        'A standalone CLI needs a standalone CLI archive, not an npm package',
        'puddle build cli produces both formats',
      );
    if (!standalone && built.cliKind === 'standalone')
      throw new CliError(
        'bad_arguments',
        'An npm CLI needs the npm .tgz package, not a standalone archive',
        'puddle build cli produces both formats',
      );
    if (standalone) await upgradeStandaloneCli(standalone, built.version, undefined, built.archive);
    else
      await runSourceCommand('npm', ['install', '-g', built.npmArchive!], { cwd: built.directory });
    logger.info(
      'Installed the source CLI and browser UI. Run `puddle refresh` for each running frontend to use it.',
    );
    return 0;
  }
  return runInstall(
    {
      cmd: 'install',
      what: built.component,
      version: built.version,
      tarball: built.archive,
      host,
    },
    logger,
  );
}
