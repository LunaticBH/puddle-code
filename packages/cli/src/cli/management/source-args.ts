import { CliError } from '../../lib/types.js';
import type { SourceComponent } from '../../lib/installation/source/types.js';
import { statSync } from 'node:fs';

export interface SourceCommand {
  cmd: 'source';
  action: 'build' | 'install';
  what: SourceComponent | 'all';
  source: string;
  ref?: string;
  outDir?: string;
  host?: string;
  version?: string;
}

export function looksLikeSource(value: string): boolean {
  if (
    /^(?:\.|\/|~\/|https?:\/\/|ssh:\/\/|git@|file:\/\/)/.test(value) ||
    value.includes('/') ||
    /\.(?:tar\.gz|tgz|zip|AppImage)$/i.test(value)
  )
    return true;
  if (value === 'local') return false;
  try {
    const entry = statSync(value);
    return entry.isDirectory() || entry.isFile();
  } catch {
    return false;
  }
}

export function sourceCommand(
  action: SourceCommand['action'],
  what: string | undefined,
  source: string | undefined,
  options: Omit<SourceCommand, 'cmd' | 'action' | 'what' | 'source'>,
): SourceCommand {
  what ??= 'all';
  const spec = /^(cli|daemon|runtime|desktop)@v?(\d+\.\d+\.\d+)$/.exec(what ?? '');
  if (spec) {
    if (action !== 'install')
      throw new CliError('bad_arguments', 'Build versions come from the source package');
    what = spec[1];
    options = { ...options, version: spec[2] };
  }
  if (!what || !['all', 'cli', 'desktop', 'daemon', 'runtime'].includes(what))
    throw new CliError(
      'bad_arguments',
      'Source builds take one of: cli | desktop | daemon | runtime',
    );
  if (options.host && !['daemon', 'runtime'].includes(what))
    throw new CliError(
      'bad_arguments',
      'Only daemon and runtime source installs accept an SSH host',
    );
  if (action === 'build' && options.host)
    throw new CliError(
      'bad_arguments',
      'Build on the target platform; build does not install on a host',
    );
  if (options.ref?.startsWith('-'))
    throw new CliError('bad_arguments', '--ref must name a branch, tag or commit');
  return {
    cmd: 'source',
    action,
    what: what as SourceCommand['what'],
    source: source ?? '.',
    ...options,
  };
}
