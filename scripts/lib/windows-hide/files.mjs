/**
 * The files the windowsHide guard reads, by the rule they are held to.
 *
 * Product sources and build scripts (`packages/*\/src`, `packages/*\/scripts`,
 * `scripts/`) must be clean. Tests and end-to-end files (`packages/*\/test`,
 * `packages/*\/e2e`) are held to the test baseline.
 */
import { readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const EXTENSIONS = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;
const SKIP = new Set(['node_modules', 'dist', 'dist-release', 'build', 'coverage']);

function walk(directory, files) {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (SKIP.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) walk(path, files);
    else if (entry.isFile() && EXTENSIONS.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      files.push(path);
    }
  }
}

/** Repository-relative names, with `/`, under `scripts/` (when asked) and `packages/*\/<part>`. */
function filesUnder(root, parts) {
  const roots = parts.includes('scripts') ? [join(root, 'scripts')] : [];
  for (const name of readdirSync(join(root, 'packages'))) {
    for (const part of parts) {
      const path = join(root, 'packages', name, part);
      try {
        if (statSync(path).isDirectory()) roots.push(path);
      } catch {
        // absent
      }
    }
  }
  const files = [];
  for (const directory of roots) walk(directory, files);
  return files.map((file) => relative(root, file).split(sep).join('/')).sort();
}

/** @param {string} root the repository root */
export function sourceFiles(root) {
  return {
    product: filesUnder(root, ['src', 'scripts']),
    tests: filesUnder(root, ['test', 'e2e']),
  };
}
