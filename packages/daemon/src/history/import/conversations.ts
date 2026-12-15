/**
 * Reads `conversations.json` from its token stream (memory and history M3,
 * roadmap section 4.2). The member is one array of conversations. Each
 * conversation is written to its own spool file as it is read: every message
 * as one record, the other fields last, so neither a long conversation nor a
 * long message is ever held whole.
 *
 * One bad conversation never fails the member. A conversation that is not an
 * object, whose `chat_messages` is not an array, that holds a message that is
 * not an object, or that passes a value cap is consumed to its end and
 * reported by its index and uuid, never by its text. A conversation with no
 * uuid cannot be merged or named (D10) and is reported too. A missing
 * `chat_messages` reads as no messages, and every other field is optional.
 */
import { isJsonObject, type JsonObject, type JsonValue } from '../archive/model.js';
import { encodeRecord } from './record.js';
import type { SkipReason } from './report.js';
import { setOwn, type SpoolFile } from './spool.js';
import { ValueBudget, ValueBuilder, ValueError, type HoldObserver, type Token } from './values.js';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type { SkipReason } from './report.js';

/** A conversation read whole into its spool file. */
export interface SpooledConversation {
  /** Its index in the member's array, from 0. */
  index: number;
  /** Lower case. */
  uuid: string;
  updatedAt: string | null;
  messages: number;
  file: SpoolFile;
  headerOffset: number;
}

export interface ConversationEvents {
  /** A fresh, private spool file for the next conversation. */
  newFile(): Promise<SpoolFile>;
  /** A complete conversation. The callee owns its file from here. */
  conversation(item: SpooledConversation): Promise<void>;
  skipped(index: number, uuid: string | null, reason: SkipReason): void;
  /** Called after each conversation, read or skipped. May throw to stop (cancellation). */
  boundary(): void;
  hold?: HoldObserver;
}

/** Thrown when the member is not an array at all. */
export class MemberShapeError extends Error {}

/** Thrown at the end of a member whose JSON stopped before its last value closed. */
export class MemberCutError extends Error {}

/** A short uuid read while a broken conversation is skipped. */
const UUID_CHARS = 64;

interface Current {
  index: number;
  file: SpoolFile;
  header: JsonObject;
  budget: ValueBudget;
  messages: number;
  bad: SkipReason | null;
  sawMessages: boolean;
  inMessages: boolean;
  uuid: string | null;
}

export class ConversationsReader {
  private depth = 0;
  private started = false;
  private finished = false;
  private index = -1;
  /** Conversations completed, read or skipped. */
  completed = 0;
  private current: Current | null = null;
  private builder: ValueBuilder | null = null;
  private target: 'header' | 'message' = 'header';
  /** A string or number item is being skipped: its chunks are ignored. */
  private scalarOpen = false;
  private keyParts: string[] | null = null;
  private keyChars = 0;
  private keyTooLong = false;
  private key: string | null = null;
  private headerKey = '';
  private uuidParts: string[] | null = null;

  constructor(private readonly events: ConversationEvents) {}

  get closed(): boolean {
    return this.finished;
  }

  /** Feeds one token. Returns a promise only while there is file work to wait for. */
  push(token: Token): void | Promise<void> {
    const before = this.depth;
    if (token.name === 'startObject' || token.name === 'startArray') this.depth++;
    if (token.name === 'endObject' || token.name === 'endArray') this.depth--;
    if (!this.started) {
      if (token.name !== 'startArray') throw new MemberShapeError();
      this.started = true;
      return;
    }
    if (this.finished) return;
    if (before === 1 && !this.current) return this.item(token);
    const current = this.current;
    if (!current) return;
    if (before === 2 && token.name === 'endObject') return this.finish(current);
    if (current.bad) return this.watchUuid(current, before, token);
    if (this.builder) return this.build(current, token);
    if (before === 2) return this.member(current, token);
    if (before === 3 && current.inMessages) {
      if (token.name === 'endArray') {
        current.inMessages = false;
        return;
      }
      if (token.name === 'startObject') {
        this.target = 'message';
        this.builder = new ValueBuilder(current.file, new ValueBudget(), this.events.hold);
        return this.build(current, token);
      }
      if (isValueStart(token)) current.bad = 'message_not_an_object';
    }
  }

  /** Ends the member. Throws when it was cut off. */
  end(): void {
    if (!this.finished) throw new MemberCutError();
  }

  /** Removes the file of a conversation cut off part-way. */
  async abandon(): Promise<void> {
    const current = this.current;
    this.current = null;
    this.builder = null;
    if (current) await current.file.remove();
  }

  /** A token directly inside the top array. */
  private async item(token: Token): Promise<void> {
    if (this.scalarOpen) {
      if (token.name === 'endString' || token.name === 'endNumber') this.scalarOpen = false;
      return;
    }
    if (token.name === 'endArray') {
      this.finished = true;
      return;
    }
    if (!isValueStart(token)) return;
    this.index++;
    if (token.name === 'startObject') {
      this.current = {
        index: this.index,
        file: await this.events.newFile(),
        header: {},
        budget: new ValueBudget(),
        messages: 0,
        bad: null,
        sawMessages: false,
        inMessages: false,
        uuid: null,
      };
      this.key = null;
      return;
    }
    // An array item's own tokens lie deeper and are ignored with no conversation open.
    if (token.name === 'startString' || token.name === 'startNumber') this.scalarOpen = true;
    this.completed++;
    this.events.skipped(this.index, null, 'not_an_object');
    this.events.boundary();
  }

  /** A token at the conversation's own level: a key, or the start of a value. */
  private member(current: Current, token: Token): void | Promise<void> {
    if (this.trackKey(token)) {
      if (this.keyTooLong) current.bad = 'key_too_long';
      return;
    }
    if (!isValueStart(token)) return;
    const key = this.key ?? '';
    this.key = null;
    if (key === 'chat_messages') {
      if (current.sawMessages) current.bad = 'duplicate_messages';
      else if (token.name !== 'startArray') current.bad = 'messages_not_an_array';
      else {
        current.sawMessages = true;
        current.inMessages = true;
      }
      return;
    }
    this.target = 'header';
    this.headerKey = key;
    this.builder = new ValueBuilder(current.file, current.budget, this.events.hold);
    return this.build(current, token);
  }

  private build(current: Current, token: Token): void | Promise<void> {
    const builder = this.builder!;
    let pending: void | Promise<void>;
    try {
      pending = builder.push(token);
    } catch (error) {
      return this.buildFailed(current, error);
    }
    if (pending) {
      return pending.then(
        () => this.built(current, builder),
        (error: unknown) => this.buildFailed(current, error),
      );
    }
    return this.built(current, builder);
  }

  private built(current: Current, builder: ValueBuilder): void | Promise<void> {
    if (!builder.done) return;
    this.builder = null;
    if (this.target === 'header') {
      setOwn(current.header, this.headerKey, builder.value);
      return;
    }
    return this.appendMessage(current, builder.value);
  }

  private async appendMessage(current: Current, value: JsonValue): Promise<void> {
    await current.file.appendRecord('message', encodeRecord(value));
    current.messages++;
  }

  private buildFailed(current: Current, error: unknown): void {
    if (!(error instanceof ValueError)) throw error;
    this.builder = null;
    current.bad = error.reason;
  }

  /** While a broken conversation is consumed, still note a short `uuid` to report it by. */
  private watchUuid(current: Current, before: number, token: Token): void {
    if (this.uuidParts !== null) {
      if (token.name === 'stringChunk') {
        this.uuidParts.push(token.value as string);
        if (this.uuidParts.join('').length > UUID_CHARS) this.uuidParts = null;
      } else if (token.name === 'endString') {
        if (current.uuid === null) current.uuid = this.uuidParts.join('');
        this.uuidParts = null;
      }
      return;
    }
    if (before !== 2) return;
    if (this.trackKey(token)) return;
    if (isValueStart(token)) {
      if (this.key === 'uuid' && token.name === 'startString') this.uuidParts = [];
      this.key = null;
    }
  }

  /** Follows a key at the conversation's level. True when the token was part of one. */
  private trackKey(token: Token): boolean {
    if (token.name === 'startKey') {
      this.keyParts = [];
      this.keyChars = 0;
      this.keyTooLong = false;
      return true;
    }
    if (this.keyParts !== null) {
      if (token.name === 'stringChunk') {
        const chunk = token.value as string;
        this.keyChars += chunk.length;
        if (this.keyChars > 1024) this.keyTooLong = true;
        else this.keyParts.push(chunk);
        return true;
      }
      if (token.name === 'endKey') {
        this.key = this.keyTooLong ? null : this.keyParts.join('');
        this.keyParts = null;
        return true;
      }
    }
    return false;
  }

  private async finish(current: Current): Promise<void> {
    this.current = null;
    this.builder = null;
    this.completed++;
    const uuid = headerUuid(current);
    if (current.bad || uuid === null) {
      await current.file.remove();
      this.events.skipped(
        current.index,
        uuid ?? reportableUuid(current.uuid),
        current.bad ?? 'missing_uuid',
      );
      this.events.boundary();
      return;
    }
    const headerOffset = await current.file.appendRecord('header', encodeRecord(current.header));
    await current.file.seal();
    const updated = current.header['updated_at'];
    await this.events.conversation({
      index: current.index,
      uuid,
      updatedAt: typeof updated === 'string' ? updated : null,
      messages: current.messages,
      file: current.file,
      headerOffset,
    });
    this.events.boundary();
  }
}

function isValueStart(token: Token): boolean {
  switch (token.name) {
    case 'startObject':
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

/** The conversation's uuid when its header holds a valid one. */
function headerUuid(current: Current): string | null {
  const raw: JsonValue | undefined = isJsonObject(current.header)
    ? current.header['uuid']
    : undefined;
  return typeof raw === 'string' && UUID.test(raw) ? raw.toLowerCase() : null;
}

/** A uuid seen in a broken conversation, only when it has a uuid's shape. */
function reportableUuid(raw: string | null): string | null {
  return raw !== null && UUID.test(raw) ? raw.toLowerCase() : null;
}
