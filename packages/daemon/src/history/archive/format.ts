/**
 * The archive Markdown writer (memory and history M2, roadmap section 4.2 and
 * D8): one imported conversation into one readable file, nothing lost.
 *
 * It never holds the conversation or its output whole. It reads the messages
 * twice, one at a time: a first pass hashes the source (D10), counts messages,
 * lists links and recovers artifacts, because the front matter and the table
 * come before the messages. The second pass writes to the injected sink. It
 * returns the byte offset and length of every message, which M4 keeps in
 * `<uuid>.offsets.json`, and the recovered artifacts, which M4 names and
 * writes. It chooses no file names.
 *
 * Pure: no file system, clock or randomness. Dates are UTC with fixed English
 * month names. Unverified against a real export until facts H1 and H2 run.
 */
import {
  ArtifactRecovery,
  LinkList,
  UNKNOWN_ARTIFACT_TYPE,
  type ArchiveLink,
  type RecoveredArtifact,
} from './artifacts.js';
import { formatDay, isoSeconds, parseExportTime } from './dates.js';
import { SourceDigest } from './digest.js';
import { analyseMessage, MessageWriter, messageUuid } from './message.js';
import { stringField, type ArchiveConversation, type Spool } from './model.js';
import { ArchiveOutput, type ArchiveSink } from './output.js';
import { archiveTitleOf } from './title.js';

export type { ArchiveSink } from './output.js';

/**
 * The archive file format version, `puddle_archive` in the front matter.
 * 2 (X1) cuts a long title and keeps it whole under "## Full title".
 */
export const ARCHIVE_FORMAT_VERSION = 2;
export const ARCHIVE_SOURCE = 'claude-app-export';

export interface WriteArchiveOptions {
  sink: ArchiveSink;
  /** Where recovered contents past the spool threshold go (M3's `spool/` folder). */
  spool: Spool;
  /** The label of the Puddle account the owner picked at import, never a Claude account id. */
  account?: string;
}

export interface MessageOffset {
  /** The message's number, from 1. */
  number: number;
  /** Byte offset of its marker line. */
  offset: number;
  /** Bytes from its marker to the next message's, or to the end of the file. */
  length: number;
  uuid?: string;
}

export interface ArchiveLinkRow extends ArchiveLink {
  /** Its row number in the file's table. */
  number: number;
}

export interface ArchiveArtifact extends RecoveredArtifact {
  /** Its row number in the file's table, which M4 puts in front of its file name. */
  number: number;
}

export interface ArchiveWriteResult {
  /** The title as the front matter holds it, cut to `TITLE_CHARS` (`title.ts`). */
  title: string;
  titleCut: boolean;
  /** Bytes written. */
  bytes: number;
  messages: MessageOffset[];
  /** The source digest, able to answer for any prefix of the messages (D10). */
  digest: SourceDigest;
  links: ArchiveLinkRow[];
  artifacts: ArchiveArtifact[];
}

/**
 * Characters YAML may not hold raw, written as `\u` escapes after JSON's own:
 * controls, the two Unicode line breaks, the byte order mark, and U+FFFE and
 * U+FFFF, which lie outside YAML 1.2's printable set.
 */
const YAML_UNSAFE = /[\p{Cc}\u{2028}\u{2029}\u{FEFF}\u{FFFE}\u{FFFF}]/gu;
/** Characters that would break a one-line heading or table cell. */
const LINE_BREAKING = /[\p{Cc}\u{2028}\u{2029}]/gu;

/** A front matter value: a JSON string on one line, which is valid YAML for any input. */
export function yamlString(value: string): string {
  return JSON.stringify(value).replace(
    YAML_UNSAFE,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

function oneLine(value: string): string {
  return value.replace(LINE_BREAKING, ' ');
}

function cell(value: string): string {
  return oneLine(value).replace(/\|/g, '\\|');
}

/** The chat's title: its name, else `Untitled chat, <date>` from its creation. */
export function archiveTitle(name: unknown, created: number | null): string {
  if (typeof name === 'string' && name.trim() !== '') return name;
  return created === null ? 'Untitled chat' : `Untitled chat, ${formatDay(created)}`;
}

function summary(count: number, created: number | null, updated: number | null): string {
  let line = `Imported from the Claude app. ${count} ${count === 1 ? 'message' : 'messages'}`;
  if (created !== null && updated !== null && formatDay(created) !== formatDay(updated)) {
    line += ` from ${formatDay(created)} to ${formatDay(updated)}`;
  } else if (created !== null) {
    line += ` on ${formatDay(created)}`;
  }
  return `${line}.`;
}

const FORMS: Record<RecoveredArtifact['form'], string> = {
  'artifact tool': 'an artifact tool call',
  'antArtifact tag': 'an antArtifact tag',
};

function table(links: ArchiveLinkRow[], artifacts: ArchiveArtifact[]): string {
  if (links.length === 0 && artifacts.length === 0) {
    return 'No artifacts or claude.ai links were found in this chat.\n';
  }
  const rows = [
    '| # | Kind | Type | Title | Link | First mentioned | Local copy |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const link of links) {
    const type = link.kind === 'other' ? '' : UNKNOWN_ARTIFACT_TYPE;
    rows.push(
      `| ${link.number} | ${link.kind} | ${type} |  | ${cell(link.url)} | message ${link.message} |  |`,
    );
  }
  for (const artifact of artifacts) {
    const copy = artifact.content === null ? '' : 'recovered from the chat';
    rows.push(
      `| ${artifact.number} | app artifact | ${artifact.type} | ${cell(artifact.title)} |  | message ${artifact.message} | ${copy} |`,
    );
  }
  let out = `${rows.join('\n')}\n`;
  if (artifacts.length > 0) {
    out += '\nRecovered contents:\n\n';
    for (const artifact of artifacts) {
      const notes = artifact.notes.length > 0 ? ` ${artifact.notes.join(' ')}` : '';
      out += `- ${artifact.number}: from ${FORMS[artifact.form]} in message ${artifact.message}.${notes}\n`;
    }
  }
  return out;
}

/** Writes `conversation` as an archive file to `options.sink`. */
export async function writeArchive(
  conversation: ArchiveConversation,
  options: WriteArchiveOptions,
): Promise<ArchiveWriteResult> {
  const header = conversation.header;
  const created = parseExportTime(stringField(header, 'created_at'));
  const updated = parseExportTime(stringField(header, 'updated_at'));
  const titled = archiveTitleOf(archiveTitle(stringField(header, 'name'), created));
  const title = titled.title;

  // First pass: digest, count, links and artifacts.
  const digest = new SourceDigest();
  const linkList = new LinkList();
  const recovery = new ArtifactRecovery(options.spool);
  for await (const message of conversation.messages()) {
    await digest.add(message);
    await analyseMessage(digest.count, message, linkList, recovery);
  }
  const links = linkList.links.map((link, index) => ({ ...link, number: index + 1 }));
  const artifacts = recovery
    .finish()
    .map((artifact, index) => ({ ...artifact, number: links.length + index + 1 }));
  const artifactRows = links.filter((link) => link.kind !== 'other').length + artifacts.length;

  const out = new ArchiveOutput(options.sink);
  const front = ['---', `puddle_archive: ${ARCHIVE_FORMAT_VERSION}`];
  front.push(`source: ${yamlString(ARCHIVE_SOURCE)}`);
  const uuid = stringField(header, 'uuid');
  if (uuid !== undefined) front.push(`uuid: ${yamlString(uuid)}`);
  front.push(`title: ${yamlString(title)}`);
  if (titled.digest !== null)
    front.push('title_cut: 1', `title_digest: ${yamlString(titled.digest)}`);
  const createdIso = created === null ? null : isoSeconds(created);
  const updatedIso = updated === null ? null : isoSeconds(updated);
  if (createdIso !== null) front.push(`created: ${yamlString(createdIso)}`);
  if (updatedIso !== null) front.push(`updated: ${yamlString(updatedIso)}`);
  front.push(`messages: ${digest.count}`, `artifacts: ${artifactRows}`);
  // How many artifacts have a file, so a reader knows their folder should be there (X1).
  const artifactFiles = artifacts.filter((artifact) => artifact.content !== null).length;
  if (artifactFiles > 0) front.push(`artifact_files: ${artifactFiles}`);
  if (options.account !== undefined) front.push(`account: ${yamlString(options.account)}`);
  front.push(`source_digest: ${yamlString(digest.digest())}`, '---');
  await out.write(
    `${front.join('\n')}\n\n# ${oneLine(title)}\n\n${summary(digest.count, created, updated)}\n\n` +
      `## Artifacts and claude.ai links\n\n${table(links, artifacts)}\n`,
  );
  // The whole title, on one line after the table: the header never has to parse it.
  if (titled.cut) await out.write(`## Full title\n\n${yamlString(titled.full)}\n\n`);
  await out.write('## Messages\n\n');

  // Second pass: every message under its marker.
  const writer = new MessageWriter(out);
  const offsets: MessageOffset[] = [];
  let number = 0;
  for await (const message of conversation.messages()) {
    number++;
    if (number > digest.count) throw new Error('the conversation changed between passes');
    const start = out.offset;
    const previous = offsets.at(-1);
    if (previous) previous.length = start - previous.offset;
    const uuid = messageUuid(message);
    offsets.push({ number, offset: start, length: 0, ...(uuid ? { uuid } : {}) });
    await writer.write(number, message);
  }
  if (number !== digest.count) throw new Error('the conversation changed between passes');
  await out.end();
  const last = offsets.at(-1);
  if (last) last.length = out.offset - last.offset;
  return {
    title,
    titleCut: titled.cut,
    bytes: out.offset,
    messages: offsets,
    digest,
    links,
    artifacts,
  };
}
