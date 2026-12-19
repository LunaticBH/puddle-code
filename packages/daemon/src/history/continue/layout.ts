/**
 * The file names of a continued chat's folder (memory and history M15a,
 * contract C3). They are agent-neutral: no agent's file name belongs here,
 * and `grep.test.ts` checks that. Paths are written with `/` and joined to
 * the folder with `path.join`, so Windows gets `\`.
 */
export const CONTINUE_HISTORY_DIR = 'history';
export const CONTINUE_PARTS_DIR = 'history/parts';
export const CONTINUE_TRANSCRIPT_FILE = 'history/transcript.md';
export const CONTINUE_OUTLINE_FILE = 'history/OUTLINE.md';
export const CONTINUE_ARTIFACTS_FILE = 'history/artifacts.md';
export const CONTINUE_PROGRESS_FILE = 'history/progress.md';
export const CONTINUE_GUIDE_FILE = 'history/CONTINUE.md';
export const CONTINUE_ARTIFACTS_DIR = 'artifacts';
/** The artifact index, inside `artifacts/` (contract C3). */
export const CONTINUE_INDEX_FILE = 'artifacts/INDEX.md';
/** Its name inside `artifacts/`, which no copy may take. */
export const CONTINUE_INDEX_NAME = 'INDEX.md';
export const CONTINUE_HANDOFF_FILE = 'HANDOFF.md';

function positive(n: number): void {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError('file number out of range');
}

/** Part `n`: four digits, more past 9,999. */
export function continuePartPath(n: number): string {
  positive(n);
  return `${CONTINUE_PARTS_DIR}/part-${String(n).padStart(4, '0')}.md`;
}

/** Outline file `k`: `OUTLINE.md` first, then `OUTLINE-<k>.md`. */
export function continueOutlinePath(k: number): string {
  positive(k);
  return k === 1 ? CONTINUE_OUTLINE_FILE : `${CONTINUE_HISTORY_DIR}/OUTLINE-${k}.md`;
}

/** Artifacts file `k`: `artifacts.md` first, then `artifacts-<k>.md` (V12). */
export function continueArtifactsPath(k: number): string {
  positive(k);
  return k === 1 ? CONTINUE_ARTIFACTS_FILE : `${CONTINUE_HISTORY_DIR}/artifacts-${k}.md`;
}
