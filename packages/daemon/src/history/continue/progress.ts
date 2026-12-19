/**
 * `history/progress.md`, the checklist of a continued chat (memory and
 * history M15a, brief section 2). Fixed text only: numbers, paths and state
 * words, never a title or a link. It stays one file of at most
 * `CONTINUE_PROGRESS_ITEMS` items: when the outline files, parts and rows
 * together pass 279, each list is cut into runs of consecutive entries.
 *
 * Its artifact items come from reading back the artifacts files this build
 * wrote, row by row, so no list of rows is held. A row read back with none
 * of the five Here forms is a builder bug.
 */
import { join } from 'node:path';
import { rowCells } from '../archive/header.js';
import type { ArchiveFs } from '../files.js';
import type { ContinueArtifactState } from './artifacts.js';
import { continueArtifactsPath, continueOutlinePath, continuePartPath } from './layout.js';
import { CONTINUE_PROGRESS_ITEMS } from './limits.js';
import { stateOfHere } from './lines.js';

/** Bytes of one line read back. */
const READ_LINE_BYTES = 128 * 1024;
const READ_BYTES = 64 * 1024;

const STATE_WORDS: Record<ContinueArtifactState, string> = {
  to_pull: 'to pull',
  recovered: 'copied',
  held: 'held',
  too_large: 'too large',
  missing: 'not copied',
};

/** One row read back: its number, kind, state, copy and artifacts file. */
interface ReadRow {
  number: number;
  kind: string;
  state: ContinueArtifactState;
  here: string;
  file: number;
}

/** Every row of the artifacts files, in order, read back from disk. */
async function* readRows(
  fs: Pick<ArchiveFs, 'open'>,
  folder: string,
  files: number,
  checkpoint: () => Promise<void>,
): AsyncGenerator<ReadRow> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (let file = 1; file <= files; file++) {
    const handle = await fs.open(join(folder, continueArtifactsPath(file)), 'r');
    try {
      const buffer = Buffer.alloc(READ_BYTES);
      let line = Buffer.alloc(0);
      let position = 0;
      for (;;) {
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
        position += bytesRead;
        const chunk = buffer.subarray(0, bytesRead);
        let start = 0;
        const lines: string[] = [];
        for (;;) {
          const newline = chunk.indexOf(0x0a, start);
          const end = newline === -1 ? chunk.length : newline;
          line = Buffer.concat([line, chunk.subarray(start, end)]);
          if (line.length > READ_LINE_BYTES) throw new Error('a continue table line is too long');
          if (newline === -1) break;
          lines.push(decoder.decode(line));
          line = Buffer.alloc(0);
          start = newline + 1;
        }
        for (const text of lines) {
          if (!/^\| [1-9][0-9]* \|/.test(text)) continue;
          const cells = rowCells(text);
          if (!cells || cells.length !== 7)
            throw new Error('a continue table row reads back wrong');
          const here = cells[6]!;
          const state = stateOfHere(here);
          if (state === undefined) throw new Error('a continue table row has no Here form');
          yield { number: Number(cells[0]), kind: cells[1]!, state, here, file };
        }
        await checkpoint();
        if (bytesRead === 0) break;
      }
    } finally {
      await handle.close();
    }
  }
}

/** Splits `count` entries into runs of `length`, as `[first, last]` numbers from 1. */
function runs(count: number, length: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let first = 1; first <= count; first += length) {
    out.push([first, Math.min(count, first + length - 1)]);
  }
  return out;
}

export interface ProgressCounts {
  outlineFiles: number;
  parts: number;
  rows: number;
  artifactsFiles: number;
}

/** The text of `history/progress.md`, built line by line through `line`. */
export async function writeProgress(
  fs: Pick<ArchiveFs, 'open'>,
  folder: string,
  counts: ProgressCounts,
  line: (text: string) => Promise<void>,
  checkpoint: () => Promise<void>,
): Promise<void> {
  const { outlineFiles, parts, rows } = counts;
  const total = outlineFiles + parts + rows;
  const length = total + 1 <= CONTINUE_PROGRESS_ITEMS ? 1 : Math.ceil(total / 276);
  for (const head of [
    '<!-- puddle:progress -->',
    '# Progress',
    '',
    'Tick each item when it is done. Start at the first unticked item.',
    '',
    '## Read the record',
    '',
  ]) {
    await line(head);
  }
  for (const [a, b] of runs(outlineFiles, length)) {
    await line(
      a === b
        ? `- [ ] ${continueOutlinePath(a)}`
        : `- [ ] ${continueOutlinePath(a)} to ${continueOutlinePath(b)}`,
    );
  }
  for (const [a, b] of runs(parts, length)) {
    await line(
      a === b
        ? `- [ ] ${continuePartPath(a)}`
        : `- [ ] ${continuePartPath(a)} to ${continuePartPath(b)}`,
    );
  }
  await line('');
  await line('## Artifacts and links');
  await line('');
  if (rows === 0) {
    await line('- (none)');
  } else {
    let first: ReadRow | null = null;
    let last: ReadRow | null = null;
    let inRun = 0;
    const flush = async () => {
      if (first === null || last === null) return;
      if (first === last) {
        const where = first.state === 'recovered' ? first.here : continueArtifactsPath(first.file);
        await line(
          `- [ ] Row ${first.number} (${first.kind}, ${STATE_WORDS[first.state]}): ${where}`,
        );
      } else {
        const files =
          first.file === last.file
            ? continueArtifactsPath(first.file)
            : `${continueArtifactsPath(first.file)} to ${continueArtifactsPath(last.file)}`;
        await line(`- [ ] Rows ${first.number} to ${last.number}: ${files}`);
      }
      first = null;
      last = null;
      inRun = 0;
    };
    for await (const row of readRows(fs, folder, counts.artifactsFiles, checkpoint)) {
      if (first === null) first = row;
      last = row;
      if (++inRun === length) await flush();
    }
    await flush();
  }
  await line('');
  await line('## Hand-off');
  await line('');
  await line('- [ ] HANDOFF.md');
}
