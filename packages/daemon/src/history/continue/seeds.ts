/**
 * The checks on the seed files a continue build writes (memory and history
 * M15a, brief section 8). The builder knows no agent: the seed files come as
 * plain `{ path, text }` data. Each path follows the chat project's seed
 * path rule (`worktrees/seed-paths.ts`). On top of it: at most
 * `CONTINUE_SEED_FILES` files of at most `CONTINUE_SEED_FILE_BYTES` each,
 * valid non-empty text with no NUL, no two paths equal or one inside the
 * other when folded (NFC, lower case), `history/CONTINUE.md` present, and no
 * path the builder owns: everything under `history/` but the guide, anything
 * under `artifacts/` or `docs/`, `INDEX.md` and `HANDOFF.md`.
 */
import { HistoryError, type HistoryErrorReason } from '../errors.js';
import { seedPathProblem } from '../../worktrees/seed-paths.js';
import {
  CONTINUE_ARTIFACTS_DIR,
  CONTINUE_GUIDE_FILE,
  CONTINUE_HANDOFF_FILE,
  CONTINUE_HISTORY_DIR,
  CONTINUE_INDEX_FILE,
  CONTINUE_INDEX_NAME,
} from './layout.js';
import { CONTINUE_SEED_FILE_BYTES, CONTINUE_SEED_FILES } from './limits.js';

export interface ContinueSeedFile {
  path: string;
  text: string;
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export function foldSeedPath(path: string): string {
  return path.normalize('NFC').toLowerCase();
}

const fold = foldSeedPath;
const GUIDE = fold(CONTINUE_GUIDE_FILE);
const OWNED_TREES = [CONTINUE_HISTORY_DIR, CONTINUE_ARTIFACTS_DIR, 'docs'].map(fold);
/**
 * `artifacts/INDEX.md` falls under `artifacts/`. M15a choice: a root
 * `INDEX.md` stays refused too, so no seed can stand where an agent might
 * look for the index.
 */
const OWNED_FILES = [CONTINUE_INDEX_NAME, CONTINUE_INDEX_FILE, CONTINUE_HANDOFF_FILE].map(fold);

/** M15a choice: the guide must be spelt exactly, so a case twin is builder-owned. */
function owned(key: string, path: string): boolean {
  if (key === GUIDE) return path !== CONTINUE_GUIDE_FILE;
  if (OWNED_FILES.includes(key)) return true;
  return OWNED_TREES.some((tree) => key === tree || key.startsWith(`${tree}/`));
}

function invalid(reason: HistoryErrorReason, part?: number): HistoryError {
  return new HistoryError(
    'history_continue_seed_invalid',
    part === undefined ? { reason } : { part, reason },
  );
}

/** Throws `history_continue_seed_invalid` for the first seed that breaks a rule. */
export function checkContinueSeeds(seeds: readonly ContinueSeedFile[]): void {
  if (seeds.length > CONTINUE_SEED_FILES) {
    throw new HistoryError('history_continue_seed_invalid', { limit: 'seedFiles' });
  }
  const files = new Set<string>();
  const dirs = new Set<string>();
  seeds.forEach((seed, index) => {
    const part = index + 1;
    if (typeof seed.path !== 'string' || seedPathProblem(seed.path) !== undefined) {
      throw invalid('seed_path', part);
    }
    if (
      typeof seed.text !== 'string' ||
      seed.text === '' ||
      seed.text.includes('\u0000') ||
      LONE_SURROGATE.test(seed.text)
    ) {
      throw invalid('seed_text', part);
    }
    if (Buffer.byteLength(seed.text, 'utf8') > CONTINUE_SEED_FILE_BYTES) {
      throw new HistoryError('history_continue_seed_invalid', {
        part,
        reason: 'seed_size',
        limit: 'seedFileBytes',
      });
    }
    const key = fold(seed.path);
    if (owned(key, seed.path)) throw invalid('seed_owned', part);
    if (files.has(key) || dirs.has(key)) throw invalid('seed_duplicate', part);
    const segments = key.split('/');
    for (let end = 1; end < segments.length; end++) {
      const dir = segments.slice(0, end).join('/');
      if (files.has(dir)) throw invalid('seed_duplicate', part);
      dirs.add(dir);
    }
    files.add(key);
  });
  if (!files.has(GUIDE)) throw invalid('seed_required');
}
