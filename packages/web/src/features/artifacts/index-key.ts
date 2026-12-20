/**
 * Where the artifact index lives and how its read is keyed (artifacts and
 * schedules A2). Kept apart and free of imports so the worktree save can
 * invalidate the read without importing the panel.
 */

/** The index Claude keeps, relative to the project folder. */
export const ARTIFACT_INDEX_PATH = 'artifacts/INDEX.md';

/** The read's key, by the folder it reads, so sessions sharing a folder share one read. */
export function artifactIndexKey(directory?: string): readonly unknown[] {
  return directory === undefined ? ['artifact-index'] : ['artifact-index', directory];
}

/** True when a saved path, relative to its root, is an artifact index. */
export function isArtifactIndexPath(path: string): boolean {
  const slashed = path.replace(/\\/g, '/').replace(/^\.\//, '');
  return slashed === ARTIFACT_INDEX_PATH || slashed.endsWith(`/${ARTIFACT_INDEX_PATH}`);
}
