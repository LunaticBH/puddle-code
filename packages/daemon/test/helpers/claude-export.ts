/**
 * Synthetic Claude app exports for the memory and history tests (M2, reused by
 * M3 to M8a). Nothing here comes from a real export: the owner's export is not
 * available (roadmap section 13). Shapes follow roadmap section 2.8, the
 * community parsers' reading of the export: a `conversations.json` array of
 * conversations with `uuid`, `name`, `created_at`, `updated_at` and
 * `chat_messages`, messages with `uuid`, `sender`, `created_at`, `content`
 * blocks (`text`, `thinking`, `tool_use`, `tool_result`), a flat `text`,
 * `attachments` (`file_name`, `file_size`, `file_type`, `extracted_content`) and
 * `files`, `projects.json` or one file per project with `prompt_template` and
 * `docs`, and an optional `memories.json` with `conversations_memory` and
 * `project_memories`.
 *
 * Anything section 2.8 does not give is marked HYPOTHETICAL where it is built:
 * the artifact tool's name and input keys, the `<antArtifact>` tag, a
 * `tool_result`'s `name` and `is_error`, a Claude Docs link's shape and the
 * field names inside a project's `docs`. Facts H1 and H2 replace them once the
 * owner's export is read.
 */
import { createWriteStream } from 'node:fs';
import { ZipFile } from 'yazl';
import {
  conversationFromJson,
  memorySpool,
  SPOOLED,
  type ArchiveConversation,
  type JsonObject,
  type JsonValue,
  type SpooledText,
} from '../../src/history/archive/model.js';
import { BacktickMeasure, Utf8Measure } from '../../src/history/archive/fences.js';

/** A uuid-shaped id built from a number, so fixtures read in order. */
export const uuidFor = (n: number): string =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A time `minutes` after 3 March 2026 10:00 UTC, in the export's ISO form with milliseconds. */
export const timeAt = (minutes: number): string =>
  new Date(Date.UTC(2026, 2, 3, 10, 0, 0) + minutes * 60_000).toISOString();

export const textBlock = (text: string | SpooledText): JsonObject => ({ type: 'text', text });

export const thinkingBlock = (thinking: string | SpooledText): JsonObject => ({
  type: 'thinking',
  thinking,
});

export const toolUseBlock = (name: string, input: JsonValue, id?: string): JsonObject => ({
  type: 'tool_use',
  ...(id === undefined ? {} : { id }),
  name,
  input,
});

/** HYPOTHETICAL: `name` and `is_error` on a result are guesses from M1's field list. */
export function toolResultBlock(
  content: JsonValue,
  options: { toolUseId?: string; name?: string; isError?: boolean } = {},
): JsonObject {
  return {
    type: 'tool_result',
    ...(options.toolUseId === undefined ? {} : { tool_use_id: options.toolUseId }),
    ...(options.name === undefined ? {} : { name: options.name }),
    content,
    ...(options.isError === undefined ? {} : { is_error: options.isError }),
  };
}

/**
 * HYPOTHETICAL: an artifact tool call. The name `artifacts` and the input keys
 * `command`, `id`, `title`, `type`, `content`, `old_str` and `new_str` are
 * guesses (M1's lists). The writer only requires the name to contain "artifact".
 */
export function artifactToolUse(
  command: 'create' | 'rewrite' | 'update' | string,
  fields: {
    id?: string;
    title?: string;
    type?: string;
    content?: string | SpooledText;
    old_str?: string | SpooledText;
    new_str?: string | SpooledText;
  },
  name = 'artifacts',
): JsonObject {
  const input: JsonObject = { command };
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) input[key] = value;
  return toolUseBlock(name, input);
}

/** HYPOTHETICAL: the `<antArtifact>` tag form in assistant text. */
export function antArtifactTag(
  attributes: { identifier?: string; title?: string; type?: string },
  content: string,
): string {
  const attrs = Object.entries(attributes)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => ` ${key}="${value}"`)
    .join('');
  return `<antArtifact${attrs}>${content}</antArtifact>`;
}

/** HYPOTHETICAL: no public source gives a Claude Docs or Sheets link's shape (fact H2). */
export const HYPOTHETICAL_DOC_LINK = `https://claude.ai/docs/${uuidFor(901)}`;

export function attachment(fields: {
  file_name?: string;
  file_size?: number;
  file_type?: string;
  extracted_content?: string | SpooledText;
}): JsonObject {
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) out[key] = value;
  return out;
}

export const fileRef = (file_name: string): JsonObject => ({ file_name });

export interface MessageFields {
  uuid?: string | null;
  sender?: string;
  created_at?: string | null;
  content?: JsonValue[];
  text?: string | SpooledText;
  attachments?: JsonObject[];
  files?: JsonObject[];
  [key: string]: JsonValue | undefined;
}

/** One message. `uuid: null` or `created_at: null` leaves the field out. */
export function message(fields: MessageFields): JsonObject {
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null) out[key] = value;
  }
  return out;
}

export const human = (n: number, content: JsonValue[], extra: MessageFields = {}): JsonObject =>
  message({ uuid: uuidFor(n), sender: 'human', created_at: timeAt(n), content, ...extra });

export const assistant = (n: number, content: JsonValue[], extra: MessageFields = {}): JsonObject =>
  message({ uuid: uuidFor(n), sender: 'assistant', created_at: timeAt(n), content, ...extra });

export function conversation(fields: {
  uuid?: string;
  name?: string;
  created_at?: string;
  updated_at?: string;
  chat_messages: JsonValue[];
  [key: string]: JsonValue | undefined;
}): JsonObject {
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) out[key] = value;
  return out;
}

/** HYPOTHETICAL inside `docs`: the `filename` and `content` keys (the gist names `docs` only). */
export function project(fields: {
  uuid: string;
  name: string;
  prompt_template?: string;
  docs?: Array<{ filename: string; content: string }>;
}): JsonObject {
  return {
    uuid: fields.uuid,
    name: fields.name,
    prompt_template: fields.prompt_template ?? '',
    docs: (fields.docs ?? []).map((doc) => ({ filename: doc.filename, content: doc.content })),
  };
}

export function memories(fields: {
  conversations_memory?: string;
  project_memories?: Record<string, string>;
}): JsonObject {
  const out: JsonObject = {};
  if (fields.conversations_memory !== undefined) {
    out['conversations_memory'] = fields.conversations_memory;
  }
  if (fields.project_memories !== undefined) out['project_memories'] = fields.project_memories;
  return out;
}

/** The writer's model of a conversation built in memory. */
export const archived = (value: JsonObject): ArchiveConversation => conversationFromJson(value);

/**
 * A spooled text held in memory as chunks of `chunkChars` characters, so a
 * test can hand the writer a large string that it must never join. `reads`
 * counts how many times its chunks were read.
 */
export function spooled(
  text: string,
  chunkChars = 64 * 1024,
): SpooledText & { readonly reads: number; readonly largestChunk: number } {
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += chunkChars) chunks.push(text.slice(i, i + chunkChars));
  const bytes = new Utf8Measure();
  const run = new BacktickMeasure();
  for (const chunk of chunks) {
    bytes.push(chunk);
    run.push(chunk);
  }
  let reads = 0;
  return {
    [SPOOLED]: true,
    bytes: bytes.end(),
    longestBacktickRun: run.longest,
    get reads() {
      return reads;
    },
    largestChunk: Math.max(0, ...chunks.map((chunk) => chunk.length)),
    async *chunks(): AsyncIterable<string> {
      reads++;
      yield* chunks;
    },
  };
}

/** A sink that keeps what the writer wrote and the size of each piece. */
export function collectingSink(): {
  write(chunk: Uint8Array): void;
  readonly chunks: Buffer[];
  bytes(): Buffer;
  text(): string;
  largest(): number;
} {
  const chunks: Buffer[] = [];
  return {
    chunks,
    write(chunk: Uint8Array): void {
      chunks.push(Buffer.from(chunk));
    },
    bytes: () => Buffer.concat(chunks),
    text: () => Buffer.concat(chunks).toString('utf8'),
    largest: () => Math.max(0, ...chunks.map((chunk) => chunk.length)),
  };
}

export { memorySpool };

export interface ExportZipContents {
  conversations?: JsonValue[];
  /** Written as `projects.json`. */
  projects?: JsonValue[];
  /** Written as `projects/<name>.json`, one per project (the gist's form). */
  projectFiles?: Record<string, JsonValue>;
  memories?: JsonValue;
  /** Written as `users.json`, which the importer must never open (D16). */
  users?: JsonValue;
  /** Any other member, by name, as raw text. */
  extra?: Record<string, string>;
}

/** Writes a synthetic export ZIP to `path` with `yazl`. */
export async function exportZip(path: string, contents: ExportZipContents): Promise<void> {
  const zip = new ZipFile();
  const add = (name: string, text: string) => zip.addBuffer(Buffer.from(text, 'utf8'), name);
  if (contents.conversations !== undefined) {
    add('conversations.json', JSON.stringify(contents.conversations));
  }
  if (contents.projects !== undefined) add('projects.json', JSON.stringify(contents.projects));
  for (const [name, value] of Object.entries(contents.projectFiles ?? {})) {
    add(`projects/${name}.json`, JSON.stringify(value));
  }
  if (contents.memories !== undefined) add('memories.json', JSON.stringify(contents.memories));
  if (contents.users !== undefined) add('users.json', JSON.stringify(contents.users));
  for (const [name, text] of Object.entries(contents.extra ?? {})) add(name, text);
  zip.end();
  await new Promise<void>((resolve, reject) => {
    const out = createWriteStream(path);
    out.on('close', () => resolve());
    out.on('error', reject);
    zip.outputStream.on('error', reject).pipe(out);
  });
}
