/**
 * The planner of a continued chat's record (memory and history M15a, brief
 * section 4). It streams the chat file once, through the archive's own line
 * reader, and calls a sink with whole output lines: the transcript's bytes,
 * the part files, the outline files and the artifacts files. The writer and
 * the count-only estimate are two sinks over this one planner, so they cannot
 * disagree about a file's layout.
 *
 * Every chunk goes to the transcript first and then through the walker, 4 KiB
 * at a time. The lines each slice makes are queued and written before the
 * next slice is pushed, and `checkpoint` runs after every `CONTINUE_CANCEL_BYTES`
 * (64 KiB) walked and at every chunk's end, so cancel, storage and clock checks
 * run at least every 64 KiB of input, never once per message.
 */
import { HistoryError } from '../errors.js';
import type { ArchiveFrontMatter } from '../archive/front-matter.js';
import type { ArchiveTableRow } from '../archive/header.js';
import { TEXT_CALL_BYTES, type ArchiveTextFile } from '../archive/text-reader.js';
import {
  countRow,
  emptyArtifactCounts,
  type ContinueArtifactCounts,
  type ContinueRow,
} from './artifacts.js';
import { CONTINUE_CANCEL_BYTES, CONTINUE_PART_LIMITS, CONTINUE_TITLE_CELL } from './limits.js';
import { artifactRowLine, codePoints, hereText } from './lines.js';
import { BodyReader } from './body.js';
import { HeaderReader } from './header.js';
import { OutlinePacker } from './outline.js';
import { PartPacker } from './packer.js';
import { ArtifactsPacker } from './table.js';
import { ArchiveWalker, type LineConsumer } from './walker.js';

export { CONTINUE_LINE_MARK, CONTINUE_PART_LIMITS } from './limits.js';
export { LineSplitter, splitLongLine } from './split.js';

/**
 * The contract's token estimate: ASCII bytes divided by 4, rounded up, plus
 * one per non-ASCII code point. It binds nothing.
 */
export function estimateTokens(bytes: Uint8Array): number {
  const count = new TokenCount();
  count.push(bytes);
  return count.value;
}

/** Running totals for `estimateTokens`, rounded once at the end. */
export class TokenCount {
  private ascii = 0;
  private other = 0;

  push(bytes: Uint8Array): void {
    for (const byte of bytes) {
      if (byte < 0x80) this.ascii++;
      else if ((byte & 0xc0) !== 0x80) this.other++;
    }
  }

  get value(): number {
    return Math.ceil(this.ascii / 4) + this.other;
  }
}

/** Where the planner's lines go. Lines come without their newline. */
export interface ContinueSink {
  transcript(chunk: Uint8Array): Promise<void>;
  partLine(part: number, line: Uint8Array): Promise<void>;
  partEnd(part: number): Promise<void>;
  outlineLine(file: number, line: Uint8Array): Promise<void>;
  outlineEnd(file: number): Promise<void>;
  /** One parsed table row with its state, before its line. */
  artifactRow(row: ContinueRow): Promise<void>;
  artifactLine(file: number, line: Uint8Array): Promise<void>;
  artifactEnd(file: number): Promise<void>;
  /** The archive reached `## Messages`: the artifacts files are done. */
  headerEnd(): Promise<void>;
  /** After every chunk: cancel, storage and clock checks. */
  checkpoint(bytesRead: number): Promise<void>;
}

export interface ContinuePlanInput {
  file: ArchiveTextFile;
  front: ArchiveFrontMatter;
  /** The state of a parsed row, from the artifact folder read before the stream. */
  classify(row: ArchiveTableRow): ContinueRow;
}

export interface ContinuePlan {
  messages: number;
  parts: number;
  outlineFiles: number;
  tokens: number;
  artifacts: ContinueArtifactCounts;
  /** Artifacts files written: `history/artifacts.md` and those after it. */
  artifactFiles: number;
}

function changed(): HistoryError {
  return new HistoryError('history_archive_changed');
}

export async function planContinue(
  input: ContinuePlanInput,
  sink: ContinueSink,
): Promise<ContinuePlan> {
  const ops: Array<() => Promise<void>> = [];
  const tokens = new TokenCount();
  const counts = emptyArtifactCounts();
  const table = new ArtifactsPacker({
    line: (file, line) => ops.push(() => sink.artifactLine(file, line)),
    end: (file) => ops.push(() => sink.artifactEnd(file)),
  });
  const parts = new PartPacker({
    line: (part, line) => {
      tokens.push(line);
      tokens.push(NEWLINE);
      ops.push(() => sink.partLine(part, line));
    },
    end: (part) => ops.push(() => sink.partEnd(part)),
  });
  let outline: OutlinePacker | undefined;
  const outlineOf = (lastArtifactsFile: number | undefined) =>
    new OutlinePacker(
      {
        line: (file, line) => {
          tokens.push(line);
          tokens.push(NEWLINE);
          ops.push(() => sink.outlineLine(file, line));
        },
        end: (file) => ops.push(() => sink.outlineEnd(file)),
      },
      lastArtifactsFile,
    );

  const body = new BodyReader(input.front.messages, parts, (entry) => outline!.entry(entry));
  const header = new HeaderReader({
    row(row) {
      const continued = input.classify(row);
      if (continued.state !== 'to_pull' && row.message === null) throw changed();
      countRow(counts, continued);
      body.marks.add(row.number, row.message);
      const line = artifactRowLine(
        row,
        hereText(continued.state, continued.copy, row.message ?? 0),
        CONTINUE_TITLE_CELL,
        CONTINUE_PART_LIMITS.lineCodePoints,
      );
      if (codePoints(line) > CONTINUE_PART_LIMITS.lineCodePoints) throw changed();
      ops.push(() => sink.artifactRow(continued));
      table.row(line);
    },
    note: (row, text) => table.note(row, text),
    end() {
      table.end();
      body.marks.seal();
      outline = outlineOf(body.marks.listed ? undefined : table.files);
      ops.push(() => sink.headerEnd());
    },
  });

  let phase: 'header' | 'body' = 'header';
  const consumer: LineConsumer = {
    marker(fields, bytes) {
      if (phase === 'header') throw changed();
      body.marker(fields, bytes);
    },
    opener(info, text) {
      if (phase === 'header') throw changed();
      body.opener(info, text);
    },
    closer() {
      if (phase === 'header') throw changed();
      body.closer();
    },
    begin(kind) {
      if (phase === 'header') header.begin(kind);
      else body.begin(kind);
    },
    data(bytes) {
      if (phase === 'header') header.data(bytes);
      else body.data(bytes);
    },
    end() {
      if (phase === 'header') {
        if (header.end()) phase = 'body';
      } else body.end();
    },
  };
  const walker = new ArchiveWalker(consumer);

  const size = input.file.size;
  let read = 0;
  let checked = 0;
  for (let window = 0; window < size; window += TEXT_CALL_BYTES) {
    for await (const chunk of input.file.chunks(window, Math.min(TEXT_CALL_BYTES, size - window))) {
      await sink.transcript(chunk);
      // Pushed in slices, each slice's output written before the next, so few
      // output lines wait at once and little survives into the old generation.
      // A check runs once per `CONTINUE_CANCEL_BYTES` walked and at each
      // chunk's end, so a larger chunk cannot stretch the time between checks.
      for (let at = 0; at < chunk.length; at += PUSH_BYTES) {
        const slice = chunk.subarray(at, at + PUSH_BYTES);
        walker.push(slice);
        for (const op of ops.splice(0)) await op();
        read += slice.length;
        if (read - checked >= CONTINUE_CANCEL_BYTES) {
          checked = read;
          await sink.checkpoint(read);
        }
      }
      if (read > checked) {
        checked = read;
        await sink.checkpoint(read);
      }
    }
  }
  if (read !== size) throw changed();
  walker.end();
  if (phase === 'header' || walker.insideFence) throw changed();
  body.finish();
  parts.finish();
  if (input.front.messages === 0) outline!.empty();
  else outline!.finish();
  for (const op of ops.splice(0)) await op();
  return {
    messages: input.front.messages,
    parts: parts.parts,
    outlineFiles: outline!.files,
    tokens: tokens.value,
    artifacts: counts,
    artifactFiles: table.files,
  };
}

const NEWLINE = new Uint8Array([0x0a]);
/** Bytes of a chunk the walker takes before the output it made is written. */
const PUSH_BYTES = 4096;
