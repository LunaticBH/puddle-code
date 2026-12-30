import { access, mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { CliError, type Logger } from '../../types.js';
import { openSource } from './checkout.js';
import type { SourceBuild, SourceComponent, SourceRunner } from './types.js';
import { buildDesktopSource } from './desktop-build.js';

interface BuildOptions {
  source: string;
  ref?: string;
  outDir?: string;
  cwd: string;
  node: string;
  platform: string;
  arch: string;
  run: SourceRunner;
  logger: Logger;
}

export async function buildSource(
  options: BuildOptions & { component: SourceComponent },
): Promise<SourceBuild> {
  return (await buildSources(options, [options.component]))[0]!;
}

export function buildAllSources(options: BuildOptions): Promise<SourceBuild[]> {
  return buildSources(options, ['daemon', 'runtime', 'desktop', 'cli']);
}

async function buildSources(
  options: BuildOptions,
  components: SourceComponent[],
): Promise<SourceBuild[]> {
  const { run, logger, platform, arch } = options;
  if (!['darwin', 'linux'].includes(platform) || !['arm64', 'x64'].includes(arch))
    throw new CliError(
      'unsupported_platform',
      `Source archives do not support ${platform}-${arch}`,
    );
  const checkout = await openSource(options.source, options.cwd, options.ref, run);
  try {
    const root = checkout.root;
    const results: SourceBuild[] = [];
    const compiled = new Set<string>();
    let dependenciesInstalled = false;
    for (const component of components) {
      const client = component === 'cli';
      const desktop = component === 'desktop';
      const packageDir = join(root, 'packages', desktop ? 'desktop' : client ? 'cli' : 'daemon');
      let version: string;
      try {
        const pkg = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'));
        if (
          pkg.name !==
            (desktop ? '@puddle-code/desktop' : client ? '@puddle-code/cli' : '@puddle/daemon') ||
          typeof pkg.version !== 'string' ||
          !/^\d+\.\d+\.\d+$/.test(pkg.version)
        )
          throw new Error('Invalid Puddle package');
        version = pkg.version;
        await access(join(root, 'pnpm-lock.yaml'));
        await access(
          desktop
            ? join(packageDir, 'scripts/package.mjs')
            : join(root, 'scripts', client ? 'build-cli-tarball.mjs' : 'build-tarball.mjs'),
        );
      } catch {
        throw new CliError(
          'bad_arguments',
          `Not a buildable Puddle source tree: ${root}`,
          'Run this command from a Puddle checkout, or provide a source path or Git URL with --source',
        );
      }
      const host = results.find((result) => result.component === 'daemon');
      if (component === 'runtime' && host) {
        results.push({ ...host, component });
        continue;
      }
      const output = resolve(options.cwd, options.outDir ?? 'dist-release');
      await mkdir(output, { recursive: true });
      // Every build has its own output, including repeated builds of one package version.
      const directory = await mkdtemp(join(output, 'local-'));
      logger.info(`building ${component} from ${root}`);
      if (!dependenciesInstalled) {
        await run('pnpm', ['install', '--frozen-lockfile'], { cwd: root });
        dependenciesInstalled = true;
      }
      const packages =
        client || desktop
          ? ['@puddle/shared', '@puddle/web', desktop ? '@puddle-code/desktop' : '@puddle-code/cli']
          : ['@puddle/shared', '@puddle/remote-transport', '@puddle/connector', '@puddle/daemon'];
      for (const pkg of packages) {
        if (compiled.has(pkg)) continue;
        await run('pnpm', ['--filter', pkg, 'build'], { cwd: root });
        compiled.add(pkg);
      }
      if (desktop) {
        const archive = await buildDesktopSource({
          root,
          directory,
          version,
          platform,
          arch,
          node: options.node,
          run,
        });
        const displayVersion = (
          await readFile(join(packageDir, 'dist/BUILD_VERSION'), 'utf8')
        ).trim();
        logger.info(`built ${archive}`);
        const protocolSource = await readFile(
          join(root, 'packages/shared/src/protocol.ts'),
          'utf8',
        );
        const protocol = /PROTOCOL_VERSION\s*=\s*{\s*major:\s*(\d+),\s*minor:\s*(\d+)\s*}/.exec(
          protocolSource,
        );
        if (!protocol)
          throw new CliError('not_installed', 'Cannot read the source desktop protocol');
        results.push({
          component,
          version,
          archive,
          directory,
          displayVersion,
          protocol: { major: Number(protocol[1]), minor: Number(protocol[2]) },
        });
        continue;
      }
      const script = client ? 'build-cli-tarball.mjs' : 'build-tarball.mjs';
      await run(
        options.node,
        [join(root, 'scripts', script), '--out-dir', directory, ...(!client ? ['--local'] : [])],
        { cwd: root },
      );
      const archive = join(
        directory,
        `${client ? 'puddle-cli' : 'puddled'}-v${version}-${platform}-${arch}.tar.gz`,
      );
      await access(archive);
      await access(`${archive}.sha256`);
      let npmArchive: string | undefined;
      if (client) {
        npmArchive = join(directory, `puddle-code-cli-${version}.tgz`);
        await run('pnpm', ['pack', '--out', npmArchive], { cwd: packageDir });
        await access(npmArchive);
      } else {
        const manifest = JSON.parse(
          await readFile(
            join(directory, 'stage', `puddled-v${version}`, 'release-manifest-v2.json'),
            'utf8',
          ),
        );
        if (
          components
            .filter((entry) => entry === 'daemon' || entry === 'runtime')
            .some((entry) => manifest.components?.[entry] !== version)
        )
          throw new CliError(
            'not_installed',
            'This checkout does not support local component archives',
            'Update its build-tarball script to support --local',
          );
      }
      logger.info(`built ${archive}`);
      results.push({
        component,
        version,
        archive,
        directory,
        ...(npmArchive ? { npmArchive } : {}),
      });
    }
    return results;
  } finally {
    await checkout.close();
  }
}
