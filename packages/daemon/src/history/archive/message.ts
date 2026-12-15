/**
 * One message of an imported chat (memory and history M2, roadmap section 4.2):
 * reading its fields from the export's JSON, finding its links and artifacts,
 * and writing it under its marker.
 *
 * The fields read follow the published export format (roadmap section 2.8):
 * `sender`, `created_at`, `uuid`, `content` blocks (`text`, `thinking`,
 * `tool_use`, `tool_result`), the flat `text`, `attachments` with `file_name`,
 * `file_size`, `file_type` and `extracted_content`, and `files` with
 * `file_name`. A `tool_result`'s `name` and `is_error` are guesses (M1's list).
 * The writer is unverified against a real export until facts H1 and H2 run.
 */
import { LinkFinder, type ArtifactRecovery, type LinkList } from './artifacts.js';
import { formatDayTime, isoSeconds, parseExportTime } from './dates.js';
import { infoName, infoString, markerLine, ProseEscaper } from './fences.js';
import {
  field,
  isArchiveText,
  isJsonObject,
  isSpooled,
  stringField,
  textChunks,
  type ArchiveText,
  type JsonValue,
} from './model.js';
import { writeJsonFence, writeTextFence, type ArchiveOutput } from './output.js';

/** The flat `text` field's stand-in for a block it could not show (evenfall guide). */
export const PLACEHOLDER = 'This block is not supported on your current device yet.';

/** Tool names remembered by `tool_use` id, to name a result that does not name itself. */
const TOOL_NAMES_KEPT = 4096;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SENDER = /^[a-z][a-z0-9_]{0,39}$/;

interface MessageView {
  sender: string | undefined;
  time: number | null;
  uuid: string | undefined;
  blocks: JsonValue[];
  text: ArchiveText | undefined;
  attachments: JsonValue[];
  files: JsonValue[];
}

function view(raw: JsonValue): MessageView {
  const content = field(raw, 'content');
  const text = field(raw, 'text');
  const attachments = field(raw, 'attachments');
  const files = field(raw, 'files');
  const uuid = stringField(raw, 'uuid');
  return {
    sender: stringField(raw, 'sender'),
    time: parseExportTime(stringField(raw, 'created_at')),
    uuid: uuid !== undefined && UUID.test(uuid) ? uuid.toLowerCase() : undefined,
    blocks: Array.isArray(content) ? content : [],
    text: isArchiveText(text) ? text : undefined,
    attachments: Array.isArray(attachments) ? attachments : [],
    files: Array.isArray(files) ? files : [],
  };
}

/** The uuid a message's marker carries, or undefined when it has none of uuid shape. */
export function messageUuid(raw: JsonValue): string | undefined {
  return view(raw).uuid;
}

function heading(sender: string | undefined, time: number | null): string {
  const who =
    sender === 'human'
      ? 'You'
      : sender === 'assistant'
        ? 'Claude'
        : sender !== undefined && SENDER.test(sender)
          ? sender
          : 'Unknown sender';
  return time === null ? `### ${who}` : `### ${who}, ${formatDayTime(time)}`;
}

/** Removes `PLACEHOLDER` from chunked text, carrying one sentence's length less one. */
class PlaceholderRemover {
  private carry = '';

  push(chunk: string): string {
    const text = (this.carry + chunk).split(PLACEHOLDER).join('');
    const keep = Math.min(text.length, PLACEHOLDER.length - 1);
    this.carry = text.slice(text.length - keep);
    return text.slice(0, text.length - keep);
  }

  end(): string {
    const rest = this.carry;
    this.carry = '';
    return rest;
  }
}

/** Every string inside a JSON value, in order. */
function* textsIn(value: JsonValue | undefined): Generator<ArchiveText> {
  if (value === undefined || value === null) return;
  if (isArchiveText(value)) {
    yield value;
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) yield* textsIn(item);
    return;
  }
  if (isJsonObject(value)) for (const item of Object.values(value)) yield* textsIn(item);
}

/** First pass over one message: its links, and artifacts from its tool calls and tags. */
export async function analyseMessage(
  number: number,
  raw: JsonValue,
  links: LinkList,
  recovery: ArtifactRecovery,
): Promise<void> {
  const message = view(raw);
  const assistant = message.sender === 'assistant';
  const scan = async (text: ArchiveText, tags: boolean): Promise<void> => {
    const finder = new LinkFinder((url) => links.add(url, number));
    const tagScanner = tags ? recovery.tags(number) : null;
    for await (const chunk of textChunks(text)) {
      finder.push(chunk);
      if (tagScanner) await tagScanner.push(chunk);
    }
    finder.end();
    if (tagScanner) await tagScanner.end();
  };
  for (const block of message.blocks) {
    const type = stringField(block, 'type');
    if (type === 'text') {
      const text = field(block, 'text');
      if (isArchiveText(text)) await scan(text, assistant);
    } else if (type === 'tool_use') {
      const input = field(block, 'input');
      await recovery.toolUse(number, field(block, 'name'), input);
      for (const text of textsIn(input)) await scan(text, false);
    } else if (type === 'tool_result') {
      for (const text of textsIn(field(block, 'content'))) await scan(text, false);
    }
  }
  if (message.blocks.length === 0 && message.text !== undefined) {
    await scan(message.text, assistant);
  }
  for (const attachment of message.attachments) {
    const extracted = field(attachment, 'extracted_content');
    if (isArchiveText(extracted)) await scan(extracted, false);
  }
}

/** State the writer keeps across messages. */
export class MessageWriter {
  /** `tool_use` id to name, oldest dropped past `TOOL_NAMES_KEPT`. */
  private readonly toolNames = new Map<string, string>();

  constructor(private readonly out: ArchiveOutput) {}

  /** Writes one message from its marker to its closing blank line. */
  async write(number: number, raw: JsonValue): Promise<void> {
    const out = this.out;
    const message = view(raw);
    const time = message.time === null ? undefined : (isoSeconds(message.time) ?? undefined);
    await out.write(
      `${markerLine({ number, sender: message.sender, time, uuid: message.uuid })}\n` +
        `${heading(message.sender, message.time)}\n`,
    );
    for (const block of message.blocks) {
      await out.write('\n');
      await this.block(block);
    }
    if (message.blocks.length === 0 && message.text !== undefined) {
      await this.fallback(message.text);
    }
    for (const attachment of message.attachments) {
      await out.write('\n');
      await this.attachment(attachment);
    }
    const files = message.files.map(
      (file) => `File: ${infoName(stringField(file, 'file_name'))}\n`,
    );
    if (files.length > 0) await out.write(`\n${files.join('')}`);
    await out.write('\n');
  }

  private async block(block: JsonValue): Promise<void> {
    const type = stringField(block, 'type');
    if (type === 'text') {
      const text = field(block, 'text');
      if (isArchiveText(text)) return this.prose(text);
    } else if (type === 'thinking') {
      const thinking = field(block, 'thinking');
      if (isArchiveText(thinking))
        return writeTextFence(this.out, infoString('thinking'), thinking);
    } else if (type === 'tool_use') {
      const name = field(block, 'name');
      const id = stringField(block, 'id');
      if (id !== undefined && typeof name === 'string') this.remember(id, name);
      return writeJsonFence(this.out, infoString('tool-call', name), field(block, 'input') ?? null);
    } else if (type === 'tool_result') {
      return this.toolResult(block);
    }
    await writeJsonFence(this.out, infoString('unknown', type), block);
  }

  private async toolResult(block: JsonValue): Promise<void> {
    const id = stringField(block, 'tool_use_id');
    const name =
      stringField(block, 'name') ?? (id === undefined ? undefined : this.toolNames.get(id));
    const info = infoString('tool-result', name);
    if (field(block, 'is_error') === true) await this.out.write('The tool reported an error.\n');
    const content = field(block, 'content');
    if (isArchiveText(content)) return writeTextFence(this.out, info, content);
    // One text block is shown as its text. Anything else keeps its JSON, so nothing is lost.
    if (Array.isArray(content) && content.length === 1) {
      const only = content[0];
      const keys = isJsonObject(only) ? Object.keys(only).sort().join(',') : '';
      const text = field(only, 'text');
      if (keys === 'text,type' && field(only, 'type') === 'text' && isArchiveText(text)) {
        return writeTextFence(this.out, info, text);
      }
    }
    await writeJsonFence(this.out, info, content ?? null);
  }

  private async attachment(attachment: JsonValue): Promise<void> {
    const name = infoName(stringField(attachment, 'file_name'));
    const size = field(attachment, 'file_size');
    const kind = stringField(attachment, 'file_type');
    let line = `Attachment: ${name}`;
    if (kind !== undefined) line += `, ${infoName(kind)}`;
    if (typeof size === 'number' && Number.isFinite(size)) line += `, ${size} bytes`;
    await this.out.write(`${line}\n`);
    const extracted = field(attachment, 'extracted_content');
    if (isArchiveText(extracted)) {
      await this.out.write('\n');
      await writeTextFence(this.out, infoString('attachment', name), extracted);
    }
  }

  /** The flat `text` field of a message with no content blocks, without the placeholder. */
  private async fallback(text: ArchiveText): Promise<void> {
    if (typeof text === 'string') {
      const cleaned = text.split(PLACEHOLDER).join('');
      if (cleaned.trim() === '') return;
      await this.out.write('\n');
      return this.prose(cleaned);
    }
    await this.out.write('\n');
    const remover = new PlaceholderRemover();
    const escaper = new ProseEscaper();
    for await (const chunk of text.chunks())
      await this.out.write(escaper.push(remover.push(chunk)));
    await this.out.write(escaper.push(remover.end()) + escaper.end());
    await this.out.endLine();
  }

  /** Prose, whole, with only the marker and opener escape of fences.ts. */
  private async prose(text: ArchiveText): Promise<void> {
    const escaper = new ProseEscaper();
    if (isSpooled(text)) {
      for await (const chunk of text.chunks()) await this.out.write(escaper.push(chunk));
    } else {
      await this.out.write(escaper.push(text));
    }
    await this.out.write(escaper.end());
    await this.out.endLine();
  }

  private remember(id: string, name: string): void {
    this.toolNames.delete(id);
    this.toolNames.set(id, name);
    if (this.toolNames.size > TOOL_NAMES_KEPT) {
      const oldest = this.toolNames.keys().next().value;
      if (oldest !== undefined) this.toolNames.delete(oldest);
    }
  }
}
