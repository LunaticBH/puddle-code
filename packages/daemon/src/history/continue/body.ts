/**
 * The messages of a chat file, turned into part units and outline entries
 * (memory and history M15a, brief section 4, step 3). Messages start at the
 * first marker and must be numbered 1 to n, n being the front matter's
 * `messages`. Only blank lines may stand between `## Messages` and the first
 * marker. The line straight after a marker must be its `###` heading: it is
 * dropped and Puddle's own heading takes its place, with who and when taken
 * from the marker, never from the heading's text.
 *
 * Prose is copied as the archive escaped it. A line over 1,000 bytes is cut
 * by the splitter, and each piece but the first is escaped again, because
 * only the first starts where the archive's line started. Fences are kept up
 * to a cap or dropped (`blocks.ts`). Blank lines are units of their own: the
 * paragraph breaks where a split run may end.
 */
import { HistoryError } from '../errors.js';
import type { FenceInfo, MarkerFields } from '../archive/fences.js';
import { FenceBlock } from './blocks.js';
import { CONTINUE_PART_LIMITS } from './limits.js';
import { codePoints, messageHeading, outlineEntry } from './lines.js';
import { ArtifactMarks, OutlineText } from './outline.js';
import { unitOf, type PartPacker } from './packer.js';
import { escapePiece, LineSplitter } from './split.js';
import type { StreamedKind } from './walker.js';

const HEADING = Buffer.from('### ', 'utf8');
const encoder = new TextEncoder();

function changed(): HistoryError {
  return new HistoryError('history_archive_changed');
}

export class BodyReader {
  readonly marks = new ArtifactMarks();
  private m = 0;
  private fields: MarkerFields | null = null;
  private markerBytes: Uint8Array | null = null;
  /** The heading line after a marker: bytes of it seen, to check its start. */
  private heading: Uint8Array | null = null;
  private headingLength = 0;
  private block: FenceBlock | null = null;
  private line: LineSplitter | null = null;
  private pieces = 0;
  private bytes = 0;
  private text: OutlineText | null = null;
  private found: string | null = null;

  constructor(
    private readonly total: number,
    private readonly parts: PartPacker,
    private readonly entry: (line: string) => void,
  ) {}

  marker(fields: MarkerFields, bytes: Uint8Array): void {
    if (this.markerBytes !== null) throw changed();
    this.endMessage();
    if (fields.number !== this.m + 1 || fields.number > this.total) throw changed();
    this.m = fields.number;
    this.fields = fields;
    this.markerBytes = bytes;
    this.found = null;
    this.parts.beginMessage(this.m);
  }

  opener(info: FenceInfo, text: string): void {
    if (this.m === 0 || this.markerBytes !== null || this.block !== null) throw changed();
    this.block = new FenceBlock(info.kind, text);
  }

  closer(): void {
    const block = this.block;
    if (block === null) throw changed();
    this.block = null;
    const lines = block.finish(this.m);
    if (codePoints(Buffer.from(lines[0]!).toString('utf8')) > CONTINUE_PART_LIMITS.lineCodePoints) {
      throw changed();
    }
    this.parts.add(unitOf(lines));
  }

  begin(kind: StreamedKind): void {
    if (kind === 'inside') {
      if (this.block === null) throw changed();
      return;
    }
    if (this.markerBytes !== null) {
      this.heading = new Uint8Array(HEADING.length);
      this.headingLength = 0;
      return;
    }
    this.bytes = 0;
    this.pieces = 0;
    this.text = this.m > 0 && this.found === null ? new OutlineText() : null;
    this.line = new LineSplitter((piece) => {
      const line = this.pieces++ === 0 ? piece : escapePiece(piece);
      this.parts.add(unitOf([line], this.bytes === 0));
    });
  }

  data(bytes: Uint8Array): void {
    if (this.block !== null) {
      this.block.data(bytes);
      return;
    }
    if (this.heading !== null) {
      const take = Math.min(bytes.length, this.heading.length - this.headingLength);
      this.heading.set(bytes.subarray(0, take), this.headingLength);
      this.headingLength += take;
      return;
    }
    if (this.m === 0) throw changed();
    this.bytes += bytes.length;
    this.text?.push(bytes);
    this.line!.push(bytes);
  }

  end(): void {
    if (this.block !== null) {
      this.block.lineEnd();
      return;
    }
    if (this.heading !== null) {
      if (this.headingLength < HEADING.length || !Buffer.from(this.heading).equals(HEADING)) {
        throw changed();
      }
      const fields = this.fields!;
      const heading = encoder.encode(
        messageHeading(this.m, this.total, fields.sender, fields.time),
      );
      this.parts.add(unitOf([this.markerBytes!, heading]));
      this.heading = null;
      this.markerBytes = null;
      return;
    }
    if (this.m === 0) {
      // Between `## Messages` and the first marker only blank lines may stand.
      if (this.bytes !== 0) throw changed();
      return;
    }
    this.line!.end();
    this.line = null;
    if (this.text !== null) {
      this.found = this.text.text();
      this.text = null;
    }
  }

  /** After the last line. */
  finish(): void {
    if (this.markerBytes !== null || this.block !== null) throw changed();
    this.endMessage();
    if (this.m !== this.total) throw changed();
  }

  private endMessage(): void {
    if (this.m === 0) return;
    const { first, last } = this.parts.endMessage();
    const fields = this.fields!;
    const line = outlineEntry({
      m: this.m,
      sender: fields.sender,
      time: fields.time,
      first,
      last,
      rows: this.marks.field(this.m),
      text: this.found,
    });
    if (codePoints(line) > CONTINUE_PART_LIMITS.lineCodePoints) {
      throw new Error('an outline entry passed the line bound');
    }
    this.entry(line);
  }
}
