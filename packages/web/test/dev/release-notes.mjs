// Shared by every browser check that loads the UI preview's shell. The preview's
// build carries a frontend release note only when this checkout's changelog for the
// web package's version has a Frontend section (vite.build.config.ts and
// ReleaseNotesHost.tsx). Decide that here, from the same sources, before touching the
// page: a release with no frontend change opens no note, and waiting for one would
// only time out.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { releaseNotes } from '../../../../scripts/lib/releases/notes.mjs';
import { releaseSection } from '../../src/features/release-notes/markdown/sections.ts';

const repo = fileURLToPath(new URL('../../../../', import.meta.url));

/** Whether this checkout's frontend build opens a frontend release note on first load. */
export function frontendReleaseNote() {
  const { version } = JSON.parse(
    readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
  );
  const notes = releaseNotes(repo, version);
  return notes !== null && releaseSection(notes, 'frontend') !== null;
}

const expected = frontendReleaseNote();

/**
 * Closes the release notes a fresh browser context opens on its first load. With a
 * note, a dialogue that never opens fails the check. With none, it returns at once.
 */
export async function closeReleaseNotes(page) {
  if (!expected) return;
  await page
    .locator('[data-release-notes]')
    .getByRole('button', { name: 'Close', exact: true })
    .click();
}
