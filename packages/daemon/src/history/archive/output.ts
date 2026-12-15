/**
 * The archive writer's byte output (memory and history M2): UTF-8 encoding with
 * a surrogate half carried between writes, a running byte count for message
 * offsets, and batching into pieces of about 64 KiB for the injected sink.
 */
import { BacktickMeasure, fenceFor, longestBacktickRun, Utf8Encoder } from './fences.js';
import { jsonBacktickRun, writeIndentedJson } from './json.js';
import type { ArchiveText, JsonValue } from './model.js';

/** Where the archive file's bytes go (M4 writes them to a temp file and renames it). */
export interface ArchiveSink {
  write(chunk: Uint8Array): void | Promise<void>;
}

const FLUSH_BYTES = 64 * 1024;

export class ArchiveOutput {
  private readonly encoder = new Utf8Encoder();
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  private written = 0;
  /** The last character written, so a block can end on its own line. */
  private last = '';

  constructor(private readonly sink: ArchiveSink) {}

  /**
   * Bytes written so far. Exact at a line boundary, which is the only place the
   * writer reads it: a newline flushes any surrogate half the encoder holds.
   */
  get offset(): number {
    return this.written;
  }

  async write(text: string): Promise<void> {
    if (text === '') return;
    this.last = text[text.length - 1]!;
    this.push(this.encoder.encode(text));
    if (this.pendingBytes >= FLUSH_BYTES) await this.flush();
  }

  /** Writes a newline unless the output already ends with one. */
  async endLine(): Promise<void> {
    if (this.last !== '\n' && this.last !== '') await this.write('\n');
  }

  async end(): Promise<void> {
    this.push(this.encoder.end());
    await this.flush();
  }

  private push(bytes: Buffer): void {
    if (bytes.length === 0) return;
    this.pending.push(bytes);
    this.pendingBytes += bytes.length;
    this.written += bytes.length;
  }

  private async flush(): Promise<void> {
    if (this.pendingBytes === 0) return;
    const chunk = this.pending.length === 1 ? this.pending[0]! : Buffer.concat(this.pending);
    this.pending = [];
    this.pendingBytes = 0;
    await this.sink.write(chunk);
  }
}

/** A fenced block of verbatim text, one backtick longer than its longest run. */
export async function writeTextFence(
  out: ArchiveOutput,
  info: string,
  text: ArchiveText,
): Promise<void> {
  const run = typeof text === 'string' ? longestBacktickRun(text) : text.longestBacktickRun;
  const fence = fenceFor(run);
  await out.write(`${fence}${info}\n`);
  if (typeof text === 'string') {
    await out.write(text);
  } else {
    // The run measured at spooling time is checked again as the text is written.
    const check = new BacktickMeasure();
    for await (const chunk of text.chunks()) {
      check.push(chunk);
      await out.write(chunk);
    }
    if (check.longest >= fence.length) throw new Error('spooled text has a longer backtick run');
  }
  await out.endLine();
  await out.write(`${fence}\n`);
}

/** A fenced block holding `value` as indented JSON. */
export async function writeJsonFence(
  out: ArchiveOutput,
  info: string,
  value: JsonValue,
): Promise<void> {
  const fence = fenceFor(jsonBacktickRun(value));
  await out.write(`${fence}${info}\n`);
  await writeIndentedJson(value, (text) => out.write(text));
  await out.write(`\n${fence}\n`);
}
