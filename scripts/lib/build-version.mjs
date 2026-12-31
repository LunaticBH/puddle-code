import { execFileSync } from 'node:child_process';

const releaseTag = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** Display metadata only: never use this label to select or compare releases. */
export function buildVersion(root, fallback) {
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }).trim();
  try {
    const hash = git('rev-parse', 'HEAD').slice(0, 7);
    const dirty = git('status', '--porcelain', '--untracked-files=normal') !== '';
    const tags = git('tag', '--merged', 'HEAD')
      .split('\n')
      .filter((tag) => releaseTag.test(tag));
    // Exact patterns exclude ci/* and malformed v* tags from git describe.
    const matches = tags.flatMap((tag) => ['--match', tag]);
    const nearest = matches.length
      ? git('describe', '--tags', '--abbrev=0', ...matches)
      : undefined;
    const base = nearest?.slice(1) ?? fallback;
    const exact = nearest && git('rev-list', '-n', '1', nearest) === git('rev-parse', 'HEAD');
    return exact && !dirty ? base : `${base}+${hash}${dirty ? '.dirty' : ''}`;
  } catch {
    // Source archives and installations without Git still have a useful version.
    return fallback;
  }
}
