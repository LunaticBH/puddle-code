/**
 * Links and artifact contents found in an imported chat (memory and history M2,
 * roadmap section 4.2).
 *
 * Links: every `https://claude.ai/` URL, listed once in order of first mention
 * with its message number. The kind comes from the chat's own artifact card
 * matcher (`artifactLinkOf` in the shared package): app artifact, Claude Code
 * artifact, or other. The doc kind matches nothing until fact H2 names a Claude
 * Docs or Sheets shape, so such a link is other. Links on other hosts are not
 * listed.
 *
 * Recovery, best effort, from two forms no primary source confirms (roadmap
 * section 2.8, fact H2), both hypothetical until the owner's export is read:
 *
 * - a `tool_use` whose name contains "artifact", with `command`, `id`, `title`,
 *   `content`, `old_str` and `new_str` in its input. Create and rewrite give a
 *   whole version. Update replaces its old text once, in order. An update whose
 *   old text is missing or empty, is not found, is found more than once
 *   (ambiguous, so refused as well), or is over the spool threshold (too large
 *   to match without holding it), fails: the artifact keeps its last whole
 *   version, says so, and later updates are not applied until the next whole
 *   version.
 * - `<antArtifact ...>...</antArtifact>` tags in assistant text. A tag left
 *   open at the end of a text is not recovered.
 *
 * Until H2 every artifact's type is `unknown`, whatever a tag or input says. A
 * recovered artifact over 16 MiB (the artifact page limit) keeps no content: it
 * stays only inside the chat file. Content over the spool threshold goes to the
 * injected spool, so no large string is held.
 */
import { artifactLinkOf } from '@puddle/shared';
import {
  ARTIFACT_FILE_BYTES,
  field,
  isArchiveText,
  readText,
  SPOOL_THRESHOLD_BYTES,
  stringField,
  textBytes,
  type ArchiveText,
  type JsonValue,
  type Spool,
} from './model.js';
import { findOnce, replaceAt } from './replace.js';
import { TagScanner } from './tags.js';

export type ArchiveLinkKind = 'app artifact' | 'Claude Code artifact' | 'other';

export interface ArchiveLink {
  /** The canonical address for an artifact kind, the link as written for other. */
  url: string;
  kind: ArchiveLinkKind;
  /** The message that first mentions it, from 1. */
  message: number;
}

/** Every artifact's type until fact H2 names the export's artifact list. */
export const UNKNOWN_ARTIFACT_TYPE = 'unknown';
/** A link longer than this is not listed. */
export const LINK_URL_CHARS = 2048;

export type RecoveryForm = 'artifact tool' | 'antArtifact tag';

export interface RecoveredArtifact {
  title: string;
  type: typeof UNKNOWN_ARTIFACT_TYPE;
  /** The last whole version, or null when it passed `ARTIFACT_FILE_BYTES`. */
  content: ArchiveText | null;
  form: RecoveryForm;
  /** The message that first mentions it, from 1. */
  message: number;
  /** Sentences for the reader: a failed update, skipped updates, a size over the limit. */
  notes: string[];
}

const OPENER = /https:\/\/claude\.ai\//gi;
const OPENER_CARRY = 'https://claude.ai/'.length - 1;
const URL_END = /[\s"'<>`)\]}|\\^]/;
const TRAILING = /[.,;:!?*]+$/;

/**
 * Finds `https://claude.ai/` URLs in chunked text. The carry is the last few
 * characters that could start an opener, or the URL being read, at most
 * `LINK_URL_CHARS`.
 */
export class LinkFinder {
  private carry = '';
  private url: string | null = null;
  private tooLong = false;

  constructor(private readonly found: (url: string) => void) {}

  push(chunk: string): void {
    let text = chunk;
    if (this.url !== null) {
      const end = text.search(URL_END);
      if (end === -1) {
        this.extend(text);
        return;
      }
      this.extend(text.slice(0, end));
      this.finishUrl();
      text = text.slice(end);
    }
    const buffer = this.carry + text;
    let consumed = 0;
    OPENER.lastIndex = 0;
    for (let match = OPENER.exec(buffer); match; match = OPENER.exec(buffer)) {
      const from = match.index;
      const rest = buffer.slice(from + match[0].length);
      const end = rest.search(URL_END);
      if (end === -1) {
        this.url = '';
        this.tooLong = false;
        this.extend(buffer.slice(from));
        this.carry = '';
        return;
      }
      const stop = from + match[0].length + end;
      this.url = buffer.slice(from, stop);
      this.tooLong = this.url.length > LINK_URL_CHARS;
      this.finishUrl();
      consumed = stop;
      OPENER.lastIndex = stop;
    }
    this.carry = buffer.slice(Math.max(consumed, buffer.length - OPENER_CARRY));
  }

  end(): void {
    if (this.url !== null) this.finishUrl();
    this.carry = '';
  }

  private extend(text: string): void {
    if (this.tooLong || this.url === null) return;
    if (this.url.length + text.length > LINK_URL_CHARS) {
      this.tooLong = true;
      this.url = '';
      return;
    }
    this.url += text;
  }

  private finishUrl(): void {
    const url = this.url;
    const tooLong = this.tooLong;
    this.url = null;
    this.tooLong = false;
    if (url === null || tooLong) return;
    const trimmed = url.replace(TRAILING, '');
    if (trimmed !== '') this.found(trimmed);
  }
}

/** The kind of a `https://claude.ai/` link and the address the table lists. */
export function classifyLink(url: string): { kind: ArchiveLinkKind; url: string } {
  const artifact = artifactLinkOf(url);
  if (artifact?.kind === 'artifact') return { kind: 'app artifact', url: artifact.url };
  if (artifact?.kind === 'code') return { kind: 'Claude Code artifact', url: artifact.url };
  return { kind: 'other', url };
}

/** The links of one chat, each once, in order of first mention. */
export class LinkList {
  private readonly byUrl = new Map<string, ArchiveLink>();

  add(raw: string, message: number): void {
    const { kind, url } = classifyLink(raw);
    if (!this.byUrl.has(url)) this.byUrl.set(url, { url, kind, message });
  }

  get links(): ArchiveLink[] {
    return Array.from(this.byUrl.values());
  }
}

interface Entry {
  title: string;
  form: RecoveryForm;
  message: number;
  content: ArchiveText | null;
  tooLarge: boolean;
  /** Why the last update failed, while later updates wait for a whole version. */
  failure: string | null;
  skipped: number;
}

const UNTITLED_ARTIFACT = 'Untitled artifact';

/** Recovers artifact contents from the forms above, in the order the chat gives them. */
export class ArtifactRecovery {
  private readonly entries = new Map<string, Entry>();
  private anonymous = 0;

  constructor(private readonly spool: Spool) {}

  /** A `tool_use` block. Ignored unless its name contains "artifact". */
  async toolUse(message: number, name: unknown, input: JsonValue | undefined): Promise<void> {
    if (typeof name !== 'string' || !name.toLowerCase().includes('artifact')) return;
    const command = stringField(input, 'command');
    const id = stringField(input, 'id');
    const content = field(input, 'content');
    if (command === 'update') {
      if (id === undefined) return;
      const entry = this.entries.get(`tool:${id}`);
      if (entry) await this.update(entry, message, input);
      return;
    }
    const whole = command === 'create' || command === 'rewrite' || command === undefined;
    if (!whole || !isArchiveText(content)) return;
    const key = id === undefined ? `tool:#${++this.anonymous}` : `tool:${id}`;
    this.whole(key, 'artifact tool', message, stringField(input, 'title'), content);
  }

  /** Scans one assistant text for `<antArtifact>` tags. Push its chunks, then `end`. */
  tags(message: number): TagScanner {
    return new TagScanner(this.spool, (title, identifier, content) => {
      const key = identifier === undefined ? `tag:#${++this.anonymous}` : `tag:${identifier}`;
      this.whole(key, 'antArtifact tag', message, title, content);
    });
  }

  /** Every recovered artifact, in order of first mention. */
  finish(): RecoveredArtifact[] {
    return Array.from(this.entries.values(), (entry) => ({
      title: entry.title,
      type: UNKNOWN_ARTIFACT_TYPE,
      content: entry.tooLarge ? null : entry.content,
      form: entry.form,
      message: entry.message,
      notes: notesOf(entry),
    }));
  }

  private whole(
    key: string,
    form: RecoveryForm,
    message: number,
    title: string | undefined,
    content: ArchiveText | null,
  ): void {
    const existing = this.entries.get(key);
    const entry: Entry = existing ?? {
      title: UNTITLED_ARTIFACT,
      form,
      message,
      content: null,
      tooLarge: false,
      failure: null,
      skipped: 0,
    };
    const named = title?.trim();
    if (named) entry.title = named;
    entry.tooLarge = content === null || textBytes(content) > ARTIFACT_FILE_BYTES;
    entry.content = entry.tooLarge ? null : content;
    entry.failure = null;
    entry.skipped = 0;
    this.entries.set(key, entry);
  }

  private async update(entry: Entry, message: number, input: JsonValue | undefined): Promise<void> {
    if (entry.tooLarge || entry.content === null) return;
    if (entry.failure !== null) {
      entry.skipped++;
      return;
    }
    const old = field(input, 'old_str');
    const replacement = field(input, 'new_str');
    // Empty old text names no place to replace, so it is refused like a missing one.
    if (!isArchiveText(old) || !isArchiveText(replacement) || textBytes(old) === 0) {
      entry.failure = `Its update in message ${message} did not apply because it named no old or new text`;
      return;
    }
    const current = entry.content;
    // Old text longer than the content cannot be found, so it is never read whole.
    if (textBytes(old) > textBytes(current)) {
      entry.failure = `Its update in message ${message} did not apply because its old text was not found`;
      return;
    }
    // Matching needs the old text whole in memory, so one over the spool
    // threshold is not matched: no large string is ever joined.
    if (textBytes(old) > SPOOL_THRESHOLD_BYTES) {
      entry.failure = `Its update in message ${message} did not apply because its old text is too large to match`;
      return;
    }
    const needle = await readText(old);
    const found = await findOnce(current, needle);
    if (found.count !== 1) {
      entry.failure =
        found.count === 0
          ? `Its update in message ${message} did not apply because its old text was not found`
          : `Its update in message ${message} did not apply because its old text was found more than once`;
      return;
    }
    const bytes = textBytes(current) - Buffer.byteLength(needle) + textBytes(replacement);
    if (bytes > ARTIFACT_FILE_BYTES) {
      entry.tooLarge = true;
      entry.content = null;
      return;
    }
    entry.content = await replaceAt(
      this.spool,
      current,
      found.at,
      needle.length,
      replacement,
      bytes,
    );
    const renamed = stringField(input, 'title')?.trim();
    if (renamed) entry.title = renamed;
  }
}

function notesOf(entry: Entry): string[] {
  const notes: string[] = [];
  if (entry.failure !== null) {
    notes.push(`${entry.failure}, so this is the last whole version.`);
    if (entry.skipped > 0) {
      notes.push(
        `${entry.skipped} later ${entry.skipped === 1 ? 'update was' : 'updates were'} not applied.`,
      );
    }
  }
  if (entry.tooLarge) {
    notes.push('It is over 16 MiB, so it stays only in the chat file.');
  }
  return notes;
}
