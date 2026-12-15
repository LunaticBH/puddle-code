/**
 * `<antArtifact ...>...</antArtifact>` tags in assistant text (memory and
 * history M2). The form is hypothetical until fact H2: no primary source shows
 * it in an export (roadmap section 2.8).
 */
import {
  ARTIFACT_FILE_BYTES,
  SPOOL_THRESHOLD_BYTES,
  type ArchiveText,
  type Spool,
  type SpoolWriter,
} from './model.js';

const TAG_OPEN = '<antArtifact';
const TAG_CLOSE = '</antArtifact>';
const TAG_ATTRIBUTES_CHARS = 4096;
const ATTRIBUTE = /([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/**
 * Reads `<antArtifact ...>...</antArtifact>` tags from one text's chunks. The
 * carry is at most the attribute text (bounded) or a closing tag's length.
 * Content past the spool threshold goes to the spool, and content past the
 * artifact limit is dropped and recorded as too large.
 */
export class TagScanner {
  private state: 'search' | 'attributes' | 'content' = 'search';
  private carry = '';
  private attributes = '';
  private parts: string[] = [];
  private bytes = 0;
  private writer: SpoolWriter | null = null;
  private tooLarge = false;

  constructor(
    private readonly spool: Spool,
    private readonly done: (
      title: string | undefined,
      identifier: string | undefined,
      content: ArchiveText | null,
    ) => void,
  ) {}

  async push(chunk: string): Promise<void> {
    let text = this.carry + chunk;
    this.carry = '';
    while (text !== '') {
      if (this.state === 'search') {
        const at = text.indexOf(TAG_OPEN);
        if (at === -1) {
          this.carry = text.slice(-(TAG_OPEN.length - 1));
          return;
        }
        text = text.slice(at + TAG_OPEN.length);
        this.state = 'attributes';
        this.attributes = '';
      } else if (this.state === 'attributes') {
        const close = text.indexOf('>');
        const piece = close === -1 ? text : text.slice(0, close);
        this.attributes += piece;
        if (this.attributes.length > TAG_ATTRIBUTES_CHARS) {
          this.state = 'search';
          text = close === -1 ? '' : text.slice(close + 1);
          continue;
        }
        if (close === -1) return;
        text = text.slice(close + 1);
        this.state = 'content';
        this.resetContent();
      } else {
        const close = text.indexOf(TAG_CLOSE);
        if (close === -1) {
          const keep = Math.min(text.length, TAG_CLOSE.length - 1);
          await this.append(text.slice(0, text.length - keep));
          this.carry = text.slice(text.length - keep);
          return;
        }
        await this.append(text.slice(0, close));
        await this.finishTag();
        text = text.slice(close + TAG_CLOSE.length);
        this.state = 'search';
      }
    }
  }

  /** Ends the text. A tag still open is not recovered. */
  async end(): Promise<void> {
    if (this.writer !== null) await this.writer.finish();
    this.writer = null;
    this.state = 'search';
    this.carry = '';
    this.parts = [];
  }

  private resetContent(): void {
    this.parts = [];
    this.bytes = 0;
    this.writer = null;
    this.tooLarge = false;
  }

  private async append(text: string): Promise<void> {
    if (text === '' || this.tooLarge) return;
    this.bytes += Buffer.byteLength(text);
    if (this.bytes > ARTIFACT_FILE_BYTES) {
      this.tooLarge = true;
      this.parts = [];
      if (this.writer !== null) await this.writer.finish();
      this.writer = null;
      return;
    }
    if (this.writer === null && this.bytes <= SPOOL_THRESHOLD_BYTES) {
      this.parts.push(text);
      return;
    }
    if (this.writer === null) {
      this.writer = this.spool.create();
      for (const part of this.parts) await this.writer.write(part);
      this.parts = [];
    }
    await this.writer.write(text);
  }

  private async finishTag(): Promise<void> {
    const attributes = parseAttributes(this.attributes);
    let content: ArchiveText | null = null;
    if (!this.tooLarge) {
      content = this.writer === null ? this.parts.join('') : await this.writer.finish();
    }
    this.done(attributes.get('title'), attributes.get('identifier'), content);
    this.resetContent();
  }
}

function parseAttributes(text: string): Map<string, string> {
  const found = new Map<string, string>();
  ATTRIBUTE.lastIndex = 0;
  for (let match = ATTRIBUTE.exec(text); match; match = ATTRIBUTE.exec(text)) {
    if (!found.has(match[1]!)) found.set(match[1]!, match[2] ?? match[3] ?? '');
  }
  return found;
}
