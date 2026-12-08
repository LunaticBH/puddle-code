/**
 * Every query that reads again when the window regains focus is listed, with the reason no event
 * keeps it current, under "Focus opt-ins" in docs/acceptance/responsiveness.md (roadmap D5). This
 * keeps the list and the code in step: a new opt-in, or one removed, fails here until both change.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const src = fileURLToPath(new URL('../../../src', import.meta.url));

/** Files under src with the number of focus settings in each that are not `false`. */
function optIns(): Record<string, number> {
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

it('matches the focus opt-ins listed in the acceptance record', () => {
  expect(optIns()).toEqual({
    'features/editor/buffers/use-buffer-transport.ts': 1,
    'features/huddle/documents/local-components.ts': 1,
    'features/huddle/documents/queries.ts': 2,
    'features/huddle/execution/HistoryDialog.tsx': 1,
    'features/settings/remote-access/RemoteAccessSection.tsx': 1,
    'lib/queries/queries.ts': 3,
    'lib/queries/worktree-queries.ts': 4,
    'lib/settings/local-sync.ts': 1,
  });
});
