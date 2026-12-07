import { ATTACHMENT_LIMITS } from '@puddle/shared';

/** Windows device names, refused as a file's stem on every platform (`CON.txt`). */
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/i;
/** Letters, marks, digits, `.`, `_`, `-` and space survive; everything else becomes `_`. */
const UNSAFE = /[^\p{L}\p{M}\p{N}._\- ]/gu;
/** An extension longer than this is part of the stem, so a cut never eats the whole name. */
const EXTENSION_BYTES = 16;

function bytes(text: string): number {
  return Buffer.byteLength(text);
}

function split(name: string): { stem: string; extension: string } {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return { stem: name, extension: '' };
  const extension = name.slice(dot);
  return bytes(extension) > EXTENSION_BYTES
    ? { stem: name, extension: '' }
    : { stem: name.slice(0, dot), extension };
}

/** Cut the stem by whole code points until stem and suffix fit, never ending on a dot or space. */
function fit(stem: string, suffix: string): string {
  const room = ATTACHMENT_LIMITS.nameBytes - bytes(suffix);
  let kept = '';
  let used = 0;
  for (const point of stem) {
    used += bytes(point);
    if (used > room) break;
    kept += point;
  }
  const cut = kept.replace(/[. ]+$/, '');
  return `${cut || 'file'}${suffix}`;
}

/**
 * The name an attachment is stored under in `uploads/` (chat mode C26): the
 * last path part of whatever the browser sent (either separator), unsafe
 * characters replaced, leading and trailing dots and spaces dropped, Windows
 * device names suffixed, and at most `ATTACHMENT_LIMITS.nameBytes` bytes with
 * the extension kept. Never empty, never `.` or `..`, never hidden.
 */
export function attachmentName(raw: string): string {
  const parts = raw.split(/[\\/]/).filter((part) => part !== '');
  const base = (parts.at(-1) ?? '')
    .normalize('NFC')
    .replace(UNSAFE, '_')
    .replace(/^[. ]+|[. ]+$/g, '');
  if (!base) return 'file';
  const { stem, extension } = split(base);
  // Windows reads the part before the first dot as the device (`CON.tar.gz`).
  const first = stem.split('.')[0]!;
  const device = first.trimEnd();
  const safeStem = RESERVED.test(device) ? `${device}_${stem.slice(first.length)}` : stem;
  return fit(safeStem, extension);
}

/** The `n`th candidate for a name already taken: `report.pdf` → `report-2.pdf`, same byte limit. */
export function numberedName(name: string, n: number): string {
  if (n <= 1) return name;
  const { stem, extension } = split(name);
  return fit(stem, `-${n}${extension}`);
}
