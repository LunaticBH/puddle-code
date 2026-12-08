import { Buffer } from 'node:buffer';
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { build } from 'esbuild';

/**
 * Loads `packages/shared/src/node/windows-arch.ts` (`peImage`) from source:
 * the archive build runs before, and without, the workspace build, and its PE
 * checks must be the shared reader the CLI and installer use, never a copy.
 */
export async function loadSharedWindowsArch(repoRoot) {
  const result = await build({
    entryPoints: [join(repoRoot, 'packages/shared/src/node/windows-arch.ts')],
    bundle: true,
    write: false,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    logLevel: 'warning',
  });
  const code = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

/**
 * Every .exe, .dll and .node under `dir` must be built for `arch` (IL-only
 * AnyCPU images run natively on both). One stray x64 binary in an arm64 tree
 * would run emulated, or fail to load into a native process. `peImage` is the
 * shared reader (`{ machine }` or null). Returns how many files were checked.
 */
export function assertWindowsTreeArch(dir, arch, peImage) {
  if (arch !== 'x64' && arch !== 'arm64') throw new Error(`unknown Windows architecture ${arch}`);
  const offenders = [];
  let checked = 0;
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      if (!/\.(exe|dll|node)$/i.test(entry.name)) continue;
      checked++;
      const image = peImage(path);
      const machine = image === null ? null : image.machine;
      if (machine !== arch && machine !== 'anycpu') {
        const name = relative(dir, path).replaceAll('\\', '/');
        offenders.push(
          `${name} (${image === null ? 'not a PE image' : (machine ?? 'another machine')})`,
        );
      }
    }
  };
  walk(dir);
  if (offenders.length > 0) {
    throw new Error(`${dir} is not a win32-${arch} tree:\n  ${offenders.join('\n  ')}`);
  }
  return checked;
}
