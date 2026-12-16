/**
 * The streaming reader for Claude app export ZIPs (memory and history M3,
 * roadmap section 4.2). It runs inside the history worker (D17), takes 1 to 8
 * ZIP parts and a private spool folder the caller made, and hands each
 * conversation to the caller as M2's model.
 *
 * - Members read: `conversations.json`, `projects.json`, `projects/*.json` and
 *   `memories.json`. Everything else is counted, and `users.json` is never
 *   opened (D16).
 * - `conversations.json` is read as a `stream-json` token stream with string
 *   chunks. Each conversation is spooled to its own file as it is read, and
 *   the ZIP stream waits while a spool write is pending, so memory stays
 *   bounded whatever the export's size.
 * - Parts may repeat a conversation. Copies merge by uuid once every part has
 *   been read: the later `updated_at` wins, then the copy with more messages,
 *   and on a tie the first copy read stays. Only then is each conversation
 *   offered, in the order it was first seen.
 * - One bad conversation never fails the import, and a member cut off
 *   part-way keeps everything complete before the fault. Caps stop the read
 *   with `history_import_too_large`.
 * - Every spool file is removed once the caller is done with its item, and all
 *   that remain are removed when the read ends, fails or is cancelled. A file
 *   that cannot be removed is counted in the report, never thrown.
 * - The report holds counts and reasons only (`report.ts`).
 */
import { randomBytes } from 'node:crypto';
import { lstatSync } from 'node:fs';
import type { Readable } from 'node:stream';
import * as core from 'stream-json/core/parser.js';
import { parseExportTime } from '../archive/dates.js';
import { isJsonObject, type ArchiveConversation, type JsonValue } from '../archive/model.js';
import { HistoryError } from '../errors.js';
import {
  ConversationsReader,
  MemberCutError,
  MemberShapeError,
  type SpooledConversation,
} from './conversations.js';
import { ItemsReader, type ItemsMode } from './items.js';
import { IMPORT_LIMITS, PARSE_PIECE_BYTES, type ImportLimits } from './limits.js';
import { decodeRecord } from './record.js';
import {
  emptyPart,
  emptyReport,
  REPORT_LIST_LIMIT,
  type ImportReadReport,
  type MemberKind,
  type PartReport,
  type SkipReason,
} from './report.js';
import { SpoolFile } from './spool.js';
import type { HoldObserver, Token } from './values.js';
import {
  checkParts,
  checksumFailed,
  classifyEntry,
  closeZip,
  openEntry,
  openPart,
  rawName,
  readable,
  zipEntries,
  type EntryOpener,
} from './zip.js';

export interface ReadExportOptions {
  /** 1 to 8 ZIP part paths, in the order the owner gave them. */
  parts: readonly string[];
  /** An existing private folder for spool files (the import's `spool/`). */
  spool: string;
  /** Lower caps, for tests. */
  limits?: Partial<ImportLimits>;
  /**
   * Polled before each member, at each conversation boundary and before each parsing piece
   * (64 KiB) inside a member. True stops the read with `history_import_cancelled`.
   */
  cancelled?: () => boolean;
  /** Opens an entry's stream. Tests inject one to see what is opened. */
  openEntry?: EntryOpener;
  /** Sees the held part of every string while it is read. */
  hold?: HoldObserver;
  /** Sees the bytes of every spool write, as they reach the disk (M4's storage check). */
  written?: (bytes: number) => void;
}

export interface OfferedConversation {
  /** The part the kept copy came from, from 1. */
  part: number;
  /** Its index in that part's `conversations.json`, from 0. */
  index: number;
  uuid: string;
  messages: number;
  /** How many conversations this read offers in all, known once every part has been read. */
  total: number;
  conversation: ArchiveConversation;
}

export interface ExportVisitor {
  conversation(item: OfferedConversation): Promise<void>;
  project?(value: JsonValue, part: number): Promise<void>;
  memories?(value: JsonValue, part: number): Promise<void>;
}

interface Kept extends SpooledConversation {
  part: number;
  updated: number;
}

/** stream-chain's end-of-input marker, the symbol the parser checks for. */
const NONE = Symbol.for('object-stream.none');

type Parse = (input: string | symbol) => { values?: Token[] } | symbol;
const jsonParser = (core as unknown as { jsonParser(options: object): Parse }).jsonParser;

/** Reads the export and offers each item to `visitor`. Resolves to the report. */
export async function readExport(
  options: ReadExportOptions,
  visitor: ExportVisitor,
): Promise<ImportReadReport> {
  const limits: ImportLimits = { ...IMPORT_LIMITS, ...options.limits };
  checkSpool(options.spool);
  checkParts(options.parts, limits);
  const read = new ExportRead(options, limits, visitor);
  try {
    for (let i = 0; i < options.parts.length; i++) await read.part(options.parts[i]!, i + 1);
    await read.offer();
  } finally {
    // Never throws: a cleanup failure never replaces the read's result or its error.
    read.report.spoolNotRemoved = await read.removeAll();
  }
  return read.report;
}

function checkSpool(path: string): void {
  try {
    const stats = lstatSync(path);
    if (stats.isDirectory() && !stats.isSymbolicLink()) return;
  } catch {
    // Refused below.
  }
  throw new HistoryError('history_import_unreadable');
}

class ExportRead {
  readonly report = emptyReport();
  private readonly kept = new Map<string, Kept>();
  private readonly files = new Set<SpoolFile>();
  /**
   * Starts every spool name of this read. A worker that was terminated mid-read ran no
   * cleanup, so files of an earlier read may still be in the folder: a fresh token keeps this
   * read from colliding with them, and they stay for the folder's owner to remove.
   */
  private readonly token = randomBytes(8).toString('hex');
  private counter = 0;
  private inflated = 0;

  constructor(
    private readonly options: ReadExportOptions,
    private readonly limits: ImportLimits,
    private readonly visitor: ExportVisitor,
  ) {}

  async part(path: string, part: number): Promise<void> {
    this.checkCancelled();
    const zip = await openPart(path, part, this.limits);
    const report = emptyPart(part);
    report.entries = zip.entryCount;
    this.report.parts.push(report);
    try {
      for await (const entry of zipEntries(zip, part)) {
        const kind = classifyEntry(rawName(entry), this.limits);
        if (kind === 'long') report.longNames++;
        else if (kind === 'users') report.users++;
        else if (kind === 'other') report.other++;
        else if (!readable(entry)) report.unreadable++;
        else {
          this.checkCancelled();
          let stream: Readable;
          try {
            stream = await (this.options.openEntry ?? openEntry)(zip, entry);
          } catch {
            report.unreadable++;
            continue;
          }
          const open = (): Promise<Readable> => (this.options.openEntry ?? openEntry)(zip, entry);
          await this.member(stream, open, kind, part);
          countMember(report, kind);
        }
      }
    } finally {
      await closeZip(zip);
    }
  }

  /** Offers every kept conversation, in the order it was first seen. */
  async offer(): Promise<void> {
    for (const kept of this.kept.values()) {
      this.checkCancelled();
      const header = decodeRecord(await kept.file.headerRecord(kept.headerOffset), kept.file);
      const file = kept.file;
      const conversation: ArchiveConversation = {
        header: isJsonObject(header) ? header : {},
        async *messages(): AsyncIterable<JsonValue> {
          for await (const json of file.messageRecords()) yield decodeRecord(json, file);
        },
      };
      try {
        await this.visitor.conversation({
          part: kept.part,
          index: kept.index,
          uuid: kept.uuid,
          messages: kept.messages,
          total: this.kept.size,
          conversation,
        });
      } finally {
        await file.remove();
      }
      this.report.conversations.offered++;
    }
  }

  /** Tries every file still held, and resolves to how many could not be removed. */
  async removeAll(): Promise<number> {
    let left = 0;
    for (const file of [...this.files]) if (!(await file.remove())) left++;
    return left;
  }

  private async member(
    stream: Readable,
    open: () => Promise<Readable>,
    kind: MemberKind,
    part: number,
  ): Promise<void> {
    const reader =
      kind === 'conversations.json' ? this.conversationsReader(part) : this.itemsReader(kind, part);
    const parse = jsonParser({ packValues: false });
    const decoder = new TextDecoder('utf-8', { ignoreBOM: false });
    const deliver = async (out: ReturnType<Parse>): Promise<void> => {
      const tokens = typeof out === 'object' && Array.isArray(out.values) ? out.values : [];
      for (const token of tokens) {
        const pending = reader.push(token);
        if (pending) await pending;
      }
    };
    let parserFailed = false;
    const feed = async (input: string | symbol): Promise<void> => {
      let out: ReturnType<Parse>;
      try {
        out = parse(input);
      } catch (error) {
        parserFailed = isParserError(error);
        throw error;
      }
      await deliver(out);
    };
    /** UTF-16 code units given to the parser before the current piece. */
    let fed = 0;
    let ended: 'complete' | 'cut' | 'shape' = 'complete';
    const iterator = stream[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
    try {
      for (;;) {
        let next: IteratorResult<Buffer>;
        try {
          next = await iterator.next();
        } catch {
          ended = 'cut';
          break;
        }
        if (next.done) {
          // Every byte was read: a checksum that fails now cuts the member at its end (X2).
          if (checksumFailed(stream)) ended = 'cut';
          break;
        }
        const buffer = next.value;
        this.inflated += buffer.length;
        this.report.inflatedBytes = this.inflated;
        if (this.inflated > this.limits.uncompressedBytes) {
          throw new HistoryError('history_import_too_large', { part, limit: 'uncompressedBytes' });
        }
        for (let at = 0; at < buffer.length && ended === 'complete'; at += PARSE_PIECE_BYTES) {
          // Also inside a conversation: one of hundreds of megabytes takes seconds, and a drain
          // must not wait for its end. Every file is removed on the way out.
          this.checkCancelled();
          const piece = buffer.subarray(at, Math.min(buffer.length, at + PARSE_PIECE_BYTES));
          const text = decoder.decode(piece, { stream: true });
          ended = await this.guard(() => feed(text));
          if (ended === 'cut' && parserFailed) {
            // The parser drops every token of a piece it fails in, which can hold the end of
            // complete items. Replay the member up to this piece, then take the piece one
            // character at a time, so each item that closed before the fault is kept.
            ended = await this.guard(() => this.replay(open, fed, text, deliver));
          }
          fed += text.length;
        }
        if (ended !== 'complete') break;
      }
      if (ended === 'complete') {
        ended = await this.guard(async () => {
          const tail = decoder.decode();
          if (tail) await feed(tail);
          await feed(NONE);
          reader.end();
        });
      }
    } finally {
      stream.destroy();
    }
    if (ended === 'complete') return;
    await reader.abandon();
    if (ended === 'shape') this.problem(() => this.report.badMembers.push({ part, member: kind }));
    else {
      const items = reader.completed;
      this.problem(() => this.report.endedEarly.push({ part, member: kind, items }));
    }
  }

  /**
   * Brings a fresh parser to the state the failed one had before `text`, by parsing the first
   * `fed` code units of the member again and discarding their tokens, then feeds `text` one
   * code point at a time. Runs at most once per member, only after invalid JSON. If the member
   * cannot be read that far again, the items already kept stand.
   */
  private async replay(
    open: () => Promise<Readable>,
    fed: number,
    text: string,
    deliver: (out: ReturnType<Parse>) => Promise<void>,
  ): Promise<void> {
    const parse = jsonParser({ packValues: false });
    const decoder = new TextDecoder('utf-8', { ignoreBOM: false });
    let seen = 0;
    let stream: Readable;
    try {
      stream = await open();
    } catch {
      throw new MemberCutError();
    }
    try {
      for await (const buffer of stream as AsyncIterable<Buffer>) {
        for (let at = 0; at < buffer.length && seen < fed; at += PARSE_PIECE_BYTES) {
          this.checkCancelled();
          const piece = buffer.subarray(at, Math.min(buffer.length, at + PARSE_PIECE_BYTES));
          let chunk = decoder.decode(piece, { stream: true });
          if (seen + chunk.length > fed) chunk = chunk.slice(0, fed - seen);
          parse(chunk);
          seen += chunk.length;
        }
        if (seen >= fed) break;
      }
    } catch (error) {
      if (error instanceof HistoryError) throw error;
      throw new MemberCutError();
    } finally {
      stream.destroy();
    }
    if (seen < fed) throw new MemberCutError();
    for (const point of text) await deliver(parse(point));
  }

  /** Runs a parsing step. Invalid JSON cuts the member, the wrong shape refuses it, anything else is thrown. */
  private async guard(step: () => Promise<void>): Promise<'complete' | 'cut' | 'shape'> {
    try {
      await step();
      return 'complete';
    } catch (error) {
      if (error instanceof MemberShapeError) return 'shape';
      if (error instanceof HistoryError) throw error;
      if (error instanceof MemberCutError || isParserError(error)) return 'cut';
      throw error;
    }
  }

  private conversationsReader(part: number): ConversationsReader {
    return new ConversationsReader({
      newFile: () => this.newFile(),
      conversation: (item) => this.keep(item, part),
      skipped: (index, uuid, reason) => this.skip(part, index, uuid, reason),
      boundary: () => this.checkCancelled(),
      ...(this.options.hold ? { hold: this.options.hold } : {}),
    });
  }

  private itemsReader(kind: MemberKind, part: number): ItemsReader {
    const memories = kind === 'memories.json';
    const mode: ItemsMode =
      kind === 'projects.json' ? 'array' : memories ? 'value' : 'value-or-array';
    const counts = memories ? this.report.memories : this.report.projects;
    return new ItemsReader(mode, {
      newFile: () => this.newFile(),
      item: async (value) => {
        if (memories) await this.visitor.memories?.(value, part);
        else await this.visitor.project?.(value, part);
        counts.offered++;
      },
      skipped: () => {
        counts.skipped++;
      },
      ...(this.options.hold ? { hold: this.options.hold } : {}),
    });
  }

  private async keep(item: SpooledConversation, part: number): Promise<void> {
    this.report.conversations.read++;
    const updated = parseExportTime(item.updatedAt) ?? -Infinity;
    const existing = this.kept.get(item.uuid);
    if (!existing) {
      if (this.kept.size >= this.limits.conversations) {
        await item.file.remove();
        this.report.conversations.read--;
        this.skip(part, item.index, item.uuid, 'too_many_conversations');
        return;
      }
      this.kept.set(item.uuid, { ...item, part, updated });
      return;
    }
    this.report.conversations.duplicates++;
    const better =
      updated > existing.updated ||
      (updated === existing.updated && item.messages > existing.messages);
    if (better) {
      await existing.file.remove();
      // Map.set keeps the first copy's place in the offering order.
      this.kept.set(item.uuid, { ...item, part, updated });
    } else {
      await item.file.remove();
    }
  }

  private skip(part: number, index: number, uuid: string | null, reason: SkipReason): void {
    this.report.conversations.skipped++;
    if (this.report.skipped.length < REPORT_LIST_LIMIT) {
      this.report.skipped.push({ part, index, uuid, reason });
    } else {
      this.report.skippedOmitted++;
    }
  }

  private problem(add: () => void): void {
    if (this.report.endedEarly.length + this.report.badMembers.length < REPORT_LIST_LIMIT) add();
    else this.report.problemsOmitted++;
  }

  private async newFile(): Promise<SpoolFile> {
    this.counter++;
    const file = await SpoolFile.create(
      this.options.spool,
      `${this.token}-${this.counter}.spool`,
      () => this.files.delete(file),
      this.options.written,
    );
    this.files.add(file);
    return file;
  }

  private checkCancelled(): void {
    if (this.options.cancelled?.()) throw new HistoryError('history_import_cancelled');
  }
}

function countMember(report: PartReport, kind: MemberKind): void {
  if (kind === 'conversations.json') report.read.conversations++;
  else if (kind === 'projects.json') report.read.projects++;
  else if (kind === 'projects/*.json') report.read.projectFiles++;
  else report.read.memories++;
}

/** stream-json throws plain errors for invalid input. Their text is never kept. */
function isParserError(error: unknown): boolean {
  return error instanceof Error && /^Parser /.test(error.message);
}
