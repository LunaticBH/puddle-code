/**
 * Reads the small members, projects and memories, from their token streams
 * (memory and history M3). Each item is built with the same caps as a message,
 * its large strings spooled to a file of its own, and handed over whole.
 *
 * - `array`: the member is an array of items (`projects.json`).
 * - `value-or-array`: one object, or an array of them (`projects/<name>.json`).
 * - `value`: one object (`memories.json`).
 *
 * An item that is not an object, or passes a cap, is counted and skipped.
 */
import type { JsonValue } from '../archive/model.js';
import type { SpoolFile } from './spool.js';
import { ValueBudget, ValueBuilder, ValueError, type HoldObserver, type Token } from './values.js';
import { MemberCutError, MemberShapeError } from './conversations.js';

export type ItemsMode = 'array' | 'value-or-array' | 'value';

export interface ItemEvents {
  newFile(): Promise<SpoolFile>;
  /** A complete item, its file sealed. The reader removes the file once this resolves. */
  item(value: JsonValue, file: SpoolFile): Promise<void>;
  skipped(): void;
  hold?: HoldObserver;
}

interface OpenItem {
  builder: ValueBuilder;
  file: SpoolFile;
}

export class ItemsReader {
  private depth = 0;
  private started = false;
  private finished = false;
  private inArray = false;
  private scalarOpen = false;
  private builder: OpenItem | null = null;
  /** Items completed, read or skipped. */
  completed = 0;

  constructor(
    private readonly mode: ItemsMode,
    private readonly events: ItemEvents,
  ) {}

  /** Feeds one token. Returns a promise only while there is file work to wait for. */
  push(token: Token): void | Promise<void> {
    const before = this.depth;
    if (token.name === 'startObject' || token.name === 'startArray') this.depth++;
    if (token.name === 'endObject' || token.name === 'endArray') this.depth--;
    if (this.finished) return;
    if (this.builder) return this.build(token);
    if (!this.started) {
      this.started = true;
      if (token.name === 'startArray' && this.mode !== 'value') {
        this.inArray = true;
        return;
      }
      if (this.mode === 'array') throw new MemberShapeError();
      if (token.name !== 'startObject') throw new MemberShapeError();
      return this.begin(token);
    }
    if (!this.inArray || before !== 1) return;
    if (this.scalarOpen) {
      if (token.name === 'endString' || token.name === 'endNumber') this.scalarOpen = false;
      return;
    }
    if (token.name === 'endArray') {
      this.finished = true;
      return;
    }
    if (token.name === 'startObject') return this.begin(token);
    if (token.name === 'startString' || token.name === 'startNumber') this.scalarOpen = true;
    if (isScalarOrArrayStart(token)) {
      this.completed++;
      this.events.skipped();
    }
  }

  end(): void {
    if (!this.finished) throw new MemberCutError();
  }

  async abandon(): Promise<void> {
    const open = this.builder;
    this.builder = null;
    if (open) await open.file.remove();
  }

  private async begin(token: Token): Promise<void> {
    const file = await this.events.newFile();
    this.builder = { builder: new ValueBuilder(file, new ValueBudget(), this.events.hold), file };
    return this.build(token);
  }

  private build(token: Token): void | Promise<void> {
    const open = this.builder!;
    let pending: void | Promise<void>;
    try {
      pending = open.builder.push(token);
    } catch (error) {
      return this.failed(open, error);
    }
    if (pending) {
      return pending.then(
        () => this.built(open),
        (error: unknown) => this.failed(open, error),
      );
    }
    return this.built(open);
  }

  private async failed(open: OpenItem, error: unknown): Promise<void> {
    if (!(error instanceof ValueError)) throw error;
    // Its remaining tokens are consumed without a builder.
    this.builder = null;
    await open.file.remove();
    this.completed++;
    this.events.skipped();
    if (!this.inArray) this.finished = true;
  }

  private built(open: OpenItem): void | Promise<void> {
    if (!open.builder.done) return;
    return this.offer(open);
  }

  private async offer(open: OpenItem): Promise<void> {
    this.builder = null;
    this.completed++;
    try {
      await open.file.seal();
      await this.events.item(open.builder.value, open.file);
    } finally {
      await open.file.remove();
    }
    if (!this.inArray) this.finished = true;
  }
}

function isScalarOrArrayStart(token: Token): boolean {
  switch (token.name) {
    case 'startArray':
    case 'startString':
    case 'startNumber':
    case 'nullValue':
    case 'trueValue':
    case 'falseValue':
      return true;
    default:
      return false;
  }
}
