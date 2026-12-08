import { CliError } from '../types.js';
import { repoSlug } from '../version.js';
import { latestComponentReleases } from '@puddle/shared/node/host-control';

/**
 * Release-version resolution for `puddle install`/`upgrade` (SPEC §10):
 * "newest" means the selected component in the latest release manifest, resolved
 * client-side so messages and pin warnings can name the version before any
 * installer runs. install.sh can resolve latest itself, but only after the
 * CLI has already committed to running it.
 */
export async function latestReleaseVersion(
  opts: { fetchFn?: typeof fetch; component?: 'frontend' | 'daemon' | 'runtime' } = {},
): Promise<string> {
  const slug = repoSlug();
  if (slug === undefined) {
    throw new CliError(
      'not_installed',
      'no release source is configured for this build',
      'name a version and pass --tarball, or set PUDDLE_REPO=owner/repo',
    );
  }
  try {
    return (await latestComponentReleases(slug, opts)).components[opts.component ?? 'daemon']
      .version;
  } catch (error) {
    throw new CliError(
      'not_installed',
      error instanceof Error ? error.message : 'Release lookup failed',
      'name a version explicitly, e.g. puddle install daemon@v0.0.32',
    );
  }
}

/**
 * The host archive a release publishes for one platform: a `.tar.gz` for
 * linux and darwin, a `.zip` for win32 (stage 4 plan, S4-9; the layout is
 * scripts/lib/host-archive/layout.mjs). install.sh builds the POSIX name
 * itself; the CLI only names Windows archives, which it installs in process.
 */
export function hostArchiveName(version: string, platform: NodeJS.Platform, arch: string): string {
  return `puddled-v${version}-${platform}-${arch}.${platform === 'win32' ? 'zip' : 'tar.gz'}`;
}

/** The download URL of one release asset, as install.sh builds it. */
export function releaseAssetUrl(slug: string, version: string, file: string): string {
  return `https://github.com/${slug}/releases/download/v${version}/${file}`;
}

/** The version a Windows host archive's file name carries, or undefined. */
export function versionFromWindowsArchive(file: string): string | undefined {
  return /^puddled-v(\d[^-]*(?:-[A-Za-z0-9.]+)?)-win32-[a-z0-9]+\.zip$/.exec(
    file.split(/[\\/]/).pop() ?? '',
  )?.[1];
}
