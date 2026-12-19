/**
 * The count-only estimate of a continue build (memory and history M15a,
 * brief section 7, contract C8). It runs the same planner as the builder
 * with a sink that writes and keeps nothing, so its parts and tokens are the
 * build's. Its clock is a deadline checked between chunks, never a timer:
 * past `CONTINUE_ESTIMATE_MS` it answers `complete: false` with the counts
 * so far. The deadline starts with the call, but the clock is checked only
 * once the artifact table has ended, so the artifact counts are always whole.
 * It never guesses from a file's size.
 */
import { HISTORY_ARCHIVE_LIMITS } from '@puddle/shared';
import { HistoryError } from '../errors.js';
import { historyPaths, type HistoryPaths } from '../paths.js';
import { ARCHIVE_FORMAT_VERSION } from '../archive/format.js';
import { FRONT_MATTER_BYTES, parseFrontMatter } from '../archive/front-matter.js';
import { openArchiveText, type TextReaderOptions } from '../archive/text-reader.js';
import {
  countRow,
  emptyArtifactCounts,
  readArtifactFolder,
  rowState,
  type ContinueArtifactCounts,
  type ContinueRow,
} from './artifacts.js';
import { CopyNames } from './copy-names.js';
import { continueFailure } from './failure.js';
import { CONTINUE_ESTIMATE_MS } from './limits.js';
import { planContinue, TokenCount, type ContinueSink } from './plan.js';

export interface ContinueEstimateResult {
  parts: number;
  tokens: number;
  complete: boolean;
  artifacts: ContinueArtifactCounts;
}

export interface ContinueEstimateDeps {
  text?: TextReaderOptions;
  clock?: () => number;
  cancelled: () => boolean;
  artifactBytes?: number;
}

const NEWLINE = new Uint8Array([0x0a]);

/** Thrown by the estimate's own checkpoint when the deadline has passed. */
class Deadline extends Error {}

export async function estimateContinue(
  source: { profilesDir: string; profile: string; uuid: string },
  deps: ContinueEstimateDeps,
): Promise<ContinueEstimateResult> {
  const clock = deps.clock ?? (() => performance.now());
  const deadline = clock() + CONTINUE_ESTIMATE_MS;
  const paths = historyPaths(source.profilesDir, source.profile);
  const cancelled = async () => {
    if (deps.cancelled()) throw new HistoryError('history_continue_cancelled');
  };
  try {
    return await estimate(source, deps, paths, clock, deadline, cancelled);
  } catch (error) {
    throw continueFailure(error);
  }
}

async function estimate(
  source: { profilesDir: string; profile: string; uuid: string },
  deps: ContinueEstimateDeps,
  paths: HistoryPaths,
  clock: () => number,
  deadline: number,
  cancelled: () => Promise<void>,
): Promise<ContinueEstimateResult> {
  const text = deps.text ?? {};
  const artifactBytes = deps.artifactBytes ?? HISTORY_ARCHIVE_LIMITS.artifactBytes;
  const chat = await openArchiveText(paths, { kind: 'chat', uuid: source.uuid }, text);
  try {
    const front = parseFrontMatter(await chat.read(0, Math.min(chat.size, FRONT_MATTER_BYTES)));
    if (front === null) throw new HistoryError('history_archive_changed');
    if (front.puddle_archive > ARCHIVE_FORMAT_VERSION) {
      throw new HistoryError('history_archive_newer');
    }
    const folder = await readArtifactFolder(paths, source.uuid, text, cancelled);
    // M15a choice: copy names are chosen without a folder, so no path is checked.
    const names = new CopyNames(null, 'linux', []);
    const tokens = new TokenCount();
    const artifacts = emptyArtifactCounts();
    let parts = 0;
    let headerDone = false;
    const counting = async (_n: number, line: Uint8Array) => {
      tokens.push(line);
      tokens.push(NEWLINE);
    };
    const sink: ContinueSink = {
      transcript: async () => {},
      partLine: counting,
      partEnd: async () => {
        parts++;
      },
      outlineLine: counting,
      outlineEnd: async () => {},
      // Every row is counted before the clock is first checked.
      artifactRow: async (row) => countRow(artifacts, row),
      artifactLine: async () => {},
      artifactEnd: async () => {},
      headerEnd: async () => {
        headerDone = true;
      },
      checkpoint: async () => {
        await cancelled();
        if (headerDone && clock() > deadline) throw new Deadline();
      },
    };
    try {
      const plan = await planContinue(
        {
          file: chat,
          front,
          classify(row): ContinueRow {
            const { state, source: name } = rowState(row, front, folder, artifactBytes);
            return {
              number: row.number,
              kind: row.kind,
              type: row.type,
              title: row.title,
              link: row.url ?? '',
              message: row.message,
              state,
              source: name,
              copy: state === 'recovered' ? names.choose(row.number, name!) : null,
            };
          },
        },
        sink,
      );
      return { parts: plan.parts, tokens: plan.tokens, complete: true, artifacts: plan.artifacts };
    } catch (error) {
      if (!(error instanceof Deadline)) throw error;
      return { parts, tokens: tokens.value, complete: false, artifacts };
    }
  } finally {
    await chat.close();
  }
}
