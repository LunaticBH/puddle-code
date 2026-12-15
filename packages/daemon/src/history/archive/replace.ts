/**
 * Text edits for artifact recovery (memory and history M2): find a needle once
 * and replace it, on a string or a spooled text, without joining a large one.
 */
import { SPOOL_THRESHOLD_BYTES, type ArchiveText, type Spool, type SpoolWriter } from './model.js';

/**
 * Where `needle` occurs in `text`: count 0, 1 or 2 (meaning two or more), and
 * the UTF-16 index of the single occurrence. Overlapping occurrences count. A
 * spooled text is searched chunk by chunk, carrying `needle.length - 1`
 * characters, so a match is never counted twice. An empty needle counts as
 * two, so it never replaces anything. Artifact recovery refuses it before
 * calling, with its own note.
 */
export async function findOnce(
  text: ArchiveText,
  needle: string,
): Promise<{ count: 0 | 1 | 2; at: number }> {
  if (needle === '') return { count: 2, at: -1 };
  if (typeof text === 'string') {
    const at = text.indexOf(needle);
    if (at === -1) return { count: 0, at: -1 };
    return { count: text.indexOf(needle, at + 1) === -1 ? 1 : 2, at };
  }
  let carry = '';
  let base = 0;
  let at = -1;
  for await (const chunk of text.chunks()) {
    const buffer = carry + chunk;
    for (let i = buffer.indexOf(needle); i !== -1; i = buffer.indexOf(needle, i + 1)) {
      if (at !== -1) return { count: 2, at };
      at = base + i;
    }
    const keep = Math.min(buffer.length, needle.length - 1);
    base += buffer.length - keep;
    carry = buffer.slice(buffer.length - keep);
  }
  return { count: at === -1 ? 0 : 1, at };
}

/** `text` with `length` code units at `at` replaced, in memory when small, else spooled. */
export async function replaceAt(
  spool: Spool,
  text: ArchiveText,
  at: number,
  length: number,
  replacement: ArchiveText,
  bytes: number,
): Promise<ArchiveText> {
  if (
    typeof text === 'string' &&
    typeof replacement === 'string' &&
    bytes <= SPOOL_THRESHOLD_BYTES
  ) {
    return text.slice(0, at) + replacement + text.slice(at + length);
  }
  const writer = spool.create();
  await writeRange(writer, text, 0, at);
  if (typeof replacement === 'string') await writer.write(replacement);
  else for await (const chunk of replacement.chunks()) await writer.write(chunk);
  await writeRange(writer, text, at + length, Infinity);
  return writer.finish();
}

/** Writes the UTF-16 range `[from, to)` of `text` to `writer`. */
async function writeRange(
  writer: SpoolWriter,
  text: ArchiveText,
  from: number,
  to: number,
): Promise<void> {
  if (typeof text === 'string') {
    const part = text.slice(from, to);
    if (part !== '') await writer.write(part);
    return;
  }
  let position = 0;
  for await (const chunk of text.chunks()) {
    const start = Math.max(from - position, 0);
    const stop = Math.min(to - position, chunk.length);
    if (start < stop) await writer.write(chunk.slice(start, stop));
    position += chunk.length;
    if (position >= to) return;
  }
}
