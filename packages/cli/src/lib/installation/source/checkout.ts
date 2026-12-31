import { mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CliError } from '../../types.js';
import type { SourceRunner } from './types.js';

export async function openSource(
  source: string,
  cwd: string,
  ref: string | undefined,
  run: SourceRunner,
) {
  const remote = /^(?:https?:\/\/|ssh:\/\/|git@)/.test(source);
  let location = source;
  if (!remote) {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source) && !source.startsWith('file://'))
      throw new CliError('bad_arguments', 'Use a local checkout or an HTTP(S)/SSH Git URL');
    location = source.startsWith('file://')
      ? fileURLToPath(source)
      : source.startsWith('~/')
        ? join(homedir(), source.slice(2))
        : resolve(cwd, source);
    try {
      location = await realpath(location);
      if (!(await stat(location)).isDirectory()) throw new Error('not a directory');
    } catch {
      throw new CliError('bad_arguments', `Source directory not found: ${location}`);
    }
    if (!ref) return { root: location, close: async () => {} };
  }
  const temporary = await mkdtemp(join(tmpdir(), 'puddle-source-'));
  const root = join(temporary, 'checkout');
  const close = () => rm(temporary, { recursive: true, force: true });
  try {
    // Full history supplies both commit selection and the nearest release display label.
    await run('git', ['clone', '--no-checkout', '--', location, root], { cwd });
    let commit: string;
    const resolveRef = (value: string) =>
      run('git', ['rev-parse', '--verify', '--end-of-options', `${value}^{commit}`], {
        cwd: root,
        capture: true,
      });
    try {
      commit = await resolveRef(ref ?? 'HEAD');
    } catch (error) {
      if (!ref) throw error;
      commit = await resolveRef(`refs/remotes/origin/${ref}`);
    }
    commit = commit.trim();
    if (!/^[0-9a-f]{40,64}$/.test(commit)) throw new Error('Git did not resolve one exact commit');
    await run('git', ['checkout', '--detach', commit], { cwd: root });
    return { root, close };
  } catch (error) {
    await close();
    throw error;
  }
}
