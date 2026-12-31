/**
 * Every query that reads again when the window regains focus is listed, with the reason no event
 * keeps it current, under "Focus opt-ins" in docs/acceptance/workspace/responsiveness.md (roadmap D5). This
 * keeps the list and the code in step: it reads both, so a new opt-in, or one removed, fails here
 * until the code and the record agree. Each bullet under "Opted in:" names one opt-in and the
 * file under packages/web/src that holds it.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const src = fileURLToPath(new URL('../../../src', import.meta.url));
const record = fileURLToPath(
  new URL('../../../../../docs/acceptance/workspace/responsiveness.md', import.meta.url),
);

/** Files under src with the number of focus settings in each that are not `false`. */
function inCode(): Record<string, number> {
  const found: Record<string, number> = {};
  for (const entry of readdirSync(src, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(ts|tsx)$/.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    const text = readFileSync(path, 'utf8');
    const values = [...text.matchAll(/refetchOnWindowFocus:\s*([^,\s}`]+)/g)];
    const count = values.filter(([, value]) => value !== 'false').length;
    if (count > 0) found[relative(src, path).split(sep).join('/')] = count;
  }
  return found;
}

/** The "Opted in:" bullets of the record, counted by the one source file each names. */
function inRecord(): Record<string, number> {
  const text = readFileSync(record, 'utf8');
  const section = text.split('\n## Focus opt-ins\n')[1]?.split('\n## ')[0];
  const list = section?.split('\nOpted in:\n')[1]?.trim().split('\n\n')[0];
  if (!list) throw new Error('no "Opted in:" list under "Focus opt-ins" in the record');
  const found: Record<string, number> = {};
  for (const bullet of list.split('\n')) {
    expect(bullet).toMatch(/^- /);
    const files = [...bullet.matchAll(/`([\w./-]+\.tsx?)`/g)].map(([, file]) => file);
    expect(files, bullet).toHaveLength(1);
    found[files[0]] = (found[files[0]] ?? 0) + 1;
  }
  return found;
}

it('matches the focus opt-ins listed in the acceptance record', () => {
  expect(inRecord()).toEqual(inCode());
});
