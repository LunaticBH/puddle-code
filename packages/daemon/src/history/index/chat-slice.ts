/**
 * Reading one slice of a chat source (memory and history M8a): find the
 * transcript in the profile's accounts, check it with `sources.ts`'s guard,
 * check the bytes before the indexed offset, then read forward with the
 * bounded line reader and project each line with the agent's hook. Nothing
 * is written here.
 */
import type { ChatTranscriptHooks } from '../../agents/adapter.js';
import { cursorHash, CURSOR_LIMITS } from '../../sessions/transcript/cursor.js';
import {
  readLines,
  readSpans,
  TranscriptLinesError,
  type LineFileIdentity,
  type ReadLinesResult,
} from '../../sessions/transcript/lines.js';
import { isHistoryError } from '../errors.js';
import type { HistoryIndex } from './db.js';
import { recordedAccounts } from './register.js';
import {
  INDEX_SLICE_BYTES,
  INDEX_SLICE_LINES,
  type CatchUpContext,
  type CatchUpDeps,
  type Read,
  type Row,
  type SourceRow,
} from './slice.js';
import { accountInProfile, guardTranscript } from './sources.js';
import { chatTexts } from './text.js';

const pause = (context: CatchUpContext) => async () => {
  context.throwIfCancelled();
  await new Promise<void>((resolve) => setImmediate(resolve));
  context.throwIfCancelled();
};

/**
 * Finds a chat source's transcript in the profile's recorded accounts, the
 * preferred one first, and checks it. Shared by catch-up and search (M9a).
 */
export async function locateChat(
  index: HistoryIndex,
  source: SourceRow,
  hooks: ChatTranscriptHooks,
  deps: Pick<CatchUpDeps, 'platform' | 'sourceFs'>,
): Promise<
  | { state: 'ok'; path: string; identity: LineFileIdentity }
  | { state: 'missing' | 'refused' | 'deferred' }
> {
  const accounts = recordedAccounts(index.db)
    .filter((account) => account.agent === source.agent)
    .sort((a, b) => Number(b.id === source.account) - Number(a.id === source.account));
  let outcome: 'missing' | 'refused' | 'deferred' = 'missing';
  // `missing` or `refused` only when every account was looked in: a passing
  // fault on an account folder or in the adapter's lookup (which throws for
  // one, `ChatTranscriptHooks.locate`) leaves the source for later and never
  // marks it done or gone (M8a review).
  let fault = false;
  for (const account of accounts) {
    const placed = await accountInProfile(
      account.configDir,
      index.profilesDir,
      index.profile,
      deps.platform,
      deps.sourceFs,
    );
    if (placed === 'deferred') fault = true;
    if (placed !== 'inside') continue;
    let located: string | null;
    try {
      located = await hooks.locate(source.ref!, { config_dir: account.configDir });
    } catch {
      fault = true;
      continue;
    }
    if (!located) continue;
    const guarded = await guardTranscript(
      hooks,
      located,
      source.ref!,
      index.profilesDir,
      deps.platform,
      deps.sourceFs,
    );
    if (guarded.state === 'ok') return guarded;
    if (guarded.state === 'refused' || outcome === 'missing') outcome = guarded.state;
  }
  // An account not looked in may hold the real transcript: neither missing nor refused yet.
  if (fault) return { state: 'deferred' };
  return { state: outcome };
}

export async function readChat(
  index: HistoryIndex,
  source: SourceRow,
  context: CatchUpContext,
  deps: CatchUpDeps,
): Promise<Read> {
  const hooks = source.agent === null ? null : await deps.hooks(source.agent);
  if (!hooks || source.ref === null) return { kind: 'refused' };
  const located = await locateChat(index, source, hooks, deps);
  if (located.state !== 'ok') return { kind: located.state };
  const from = source.position;
  const files = deps.files ? { files: deps.files } : {};
  let result: ReadLinesResult;
  try {
    result = await readLines(located.path, {
      from,
      ...(source.inside === null ? {} : { inside: source.inside }),
      identity: located.identity,
      ...files,
      skipType: (type) => hooks.skipType(type),
      maxLines: INDEX_SLICE_LINES,
      maxRawBytes: INDEX_SLICE_BYTES,
      pause: pause(context),
      boundaryHash: { bytes: CURSOR_LIMITS.hashBytes, hash: cursorHash },
    });
  } catch (error) {
    if (isHistoryError(error)) throw error;
    if (!(error instanceof TranscriptLinesError)) return { kind: 'deferred' };
    if (error.code === 'beyond_end' || error.code === 'invalid_range') return { kind: 'reset' };
    if (error.code === 'missing') return { kind: 'missing' };
    if (error.code === 'not_file') return { kind: 'refused' };
    return { kind: 'deferred' };
  }
  if (from > 0) {
    const first = result.lines[0];
    let before: string | undefined =
      source.inside === null && first?.offset === from ? first.hashBefore : undefined;
    if (before === undefined) {
      try {
        const span = Math.min(CURSOR_LIMITS.hashBytes, from);
        const read = await readSpans(located.path, [{ position: from - span, length: span }], {
          identity: located.identity,
          ...files,
        });
        if (read.size < from) return { kind: 'reset' };
        before = cursorHash(read.buffers[0]!);
      } catch {
        return { kind: 'deferred' };
      }
    }
    if (before !== source.prefix_hash) return { kind: 'reset' };
  }
  const rows: Row[] = [];
  let at = 0;
  for (const line of result.lines) {
    context.throwIfCancelled();
    await deps.onItem?.(at);
    at += 1;
    if (line.kind !== 'record') continue;
    let entries;
    try {
      entries = hooks.project(line, `o${line.offset}`).entries;
    } catch {
      continue;
    }
    for (const text of chatTexts(entries))
      rows.push({ ...text, offset: line.offset, length: line.end - line.offset, number: null });
  }
  let hash = source.prefix_hash;
  const last = result.lines.at(-1);
  if (result.next !== from || hash === null) {
    if (result.inside === null && last?.end === result.next && last.hashAfter !== undefined) {
      hash = last.hashAfter;
    } else {
      try {
        const span = Math.min(CURSOR_LIMITS.hashBytes, result.next);
        const read = await readSpans(
          located.path,
          [{ position: result.next - span, length: span }],
          { identity: located.identity, ...files },
        );
        hash = cursorHash(read.buffers[0]!);
      } catch {
        return { kind: 'deferred' };
      }
    }
  }
  return {
    kind: 'rows',
    rows,
    update: { position: result.next, inside: result.inside, prefix_hash: hash, size: result.size },
    more: !result.done,
  };
}
