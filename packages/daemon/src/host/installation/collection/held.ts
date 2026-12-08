import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Release collection is held on Windows hosts (stage 4 plan, S4-11): there is
 * no reference-aware retirement under Windows file locks yet, so every
 * release tree is retained. One line at startup says so and how many trees
 * there are; their size is not measured, since walking every tree would
 * cost each start far more than the line is worth.
 */
export function logHeldReleaseCollection(
  home: string,
  log: (line: string) => void = (line) => console.log(line),
): void {
  let trees = 0;
  try {
    trees = readdirSync(join(home, 'bin', 'versions'), { withFileTypes: true }).filter((entry) =>
      entry.isDirectory(),
    ).length;
  } catch {
    // No installed release (a development daemon): nothing is retained.
  }
  log(
    `release collection is held on Windows hosts: ${trees} release tree(s) under bin\\versions are kept`,
  );
}
