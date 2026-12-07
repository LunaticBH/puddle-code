import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, renameSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Metadata-only release for resolution/dispatch tests; never starts a process. */
export function runtimeRelease(home: string, build = '1.2.3', protocol = '1.0') {
  const name = `${build}~${randomUUID().slice(0, 6)}`;
  const release = join(home, 'bin', 'versions', name);
  mkdirSync(join(release, 'bin'), { recursive: true });
  mkdirSync(join(release, 'daemon'));
  writeFileSync(join(release, 'VERSION'), `${build}\n`);
  writeFileSync(join(release, 'RUNTIME_PROTOCOL'), `${protocol}\n`);
  writeFileSync(join(release, 'bin', 'node'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
  writeFileSync(join(release, 'daemon', 'puddler.mjs'), '// metadata fixture\n');
  const select = () => {
    const temporary = join(home, 'bin', `select-${randomUUID()}`);
    const selector = join(home, 'bin', 'runtime-current');
    if (process.platform !== 'win32') {
      symlinkSync(`versions/${name}`, temporary);
      renameSync(temporary, selector);
      return;
    }
    // A Windows selector is a junction, which cannot be renamed over another
    // one (EPERM): the installer's two steps (shared installation/windows/selector.ts).
    symlinkSync(release, temporary, 'junction');
    try {
      if (lstatSync(selector).isSymbolicLink()) rmdirSync(selector);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    renameSync(temporary, selector);
  };
  return { release, select };
}
