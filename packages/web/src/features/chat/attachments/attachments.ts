import { ATTACHMENT_LIMITS, supportsApplicationFeature, UPLOADS_DIR } from '@puddle/shared';

/**
 * The minor that writes attachments into the worktree's own `uploads/`
 * (28.52, chat-mode C26). An older daemon ignores `destination` and would
 * write into the worktree root, overwriting a file of the same name, so the
 * chat offers no attachments there.
 */
export const ATTACHMENTS_FEATURE = { major: 28, minor: 52 } as const;

/**
 * Whether the chat offers attachments. Remote leases may not name a
 * destination until the remote review (C33), so a remote transport gets none.
 */
export function chatAttachments(
  protocol: { major: number; minor: number } | null | undefined,
  remote: boolean,
): boolean {
  return !remote && supportsApplicationFeature(protocol, ATTACHMENTS_FEATURE);
}

const MiB = 1024 * 1024;

/** Fixed wording. An error's own message never reaches the owner (lesson i). */
export const ATTACHMENT_TEXT = {
  tooMany: `Attach at most ${ATTACHMENT_LIMITS.files} files at once. Nothing was attached.`,
  tooLarge: `Attach at most ${ATTACHMENT_LIMITS.requestBytes / MiB} MiB at once. Nothing was attached.`,
  refusedSize: 'The host refused the files as too large. Nothing was attached.',
  notAFolder: 'uploads is not a folder in this worktree. Nothing was attached.',
  refused: 'The host refused the attachment. Nothing was attached.',
  uncertain: 'Attaching failed. Check uploads/ before attaching again.',
  offline: 'The connection is down. Nothing was attached.',
  connection:
    'The connection changed. No paths were inserted. Check uploads/ before attaching again.',
  connectionSaved:
    'The connection changed after the files were saved in uploads/. No paths were inserted.',
  cancelled: 'Cancelled. No paths were inserted. Check uploads/ before attaching again.',
  cancelledSaved: 'Cancelled after the files were saved in uploads/. No paths were inserted.',
  busy: 'Files added while attaching were not attached.',
  unsafePath: 'A saved attachment could not be inserted. Check uploads/.',
  tracked: 'uploads/ is tracked in this worktree, so new files there may not show in git status.',
} as const;

/**
 * What a batch that ended without inserting paths says. The daemon may have
 * written the files before the abort reached it, so the note points at
 * `uploads/`. With `saved` the reply arrived and the files are certainly there.
 */
export function interruptionText(reason: 'connection' | 'cancelled', saved: boolean): string {
  if (reason === 'connection')
    return saved ? ATTACHMENT_TEXT.connectionSaved : ATTACHMENT_TEXT.connection;
  return saved ? ATTACHMENT_TEXT.cancelledSaved : ATTACHMENT_TEXT.cancelled;
}

export interface AttachmentCandidate {
  name: string;
  size: number;
  /** The file's type, which the browser writes into its part's header. */
  type?: string;
  /** A dropped folder, which the upload cannot carry. */
  directory?: boolean;
}

/**
 * Room for the framing a browser writes around each part: two dashes, a
 * boundary of at most 70 characters and a line break, the disposition line
 * with the escaped name, the type line, the blank line and the closing break.
 * The fixed part is generous, and the name counts three times since escaping
 * turns a quote or a line break into three bytes.
 */
const PART_FRAMING_BYTES = 512;
const REQUEST_FRAMING_BYTES = 512;

const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;

/**
 * The most bytes the multipart request for these files can take. The daemon
 * compares the request's Content-Length with `ATTACHMENT_LIMITS.requestBytes`,
 * and that length holds the framing as well as the files.
 */
export function attachmentBodyBytes(candidates: readonly AttachmentCandidate[]): number {
  return candidates.reduce(
    (total, candidate) =>
      total +
      candidate.size +
      PART_FRAMING_BYTES +
      3 * utf8Bytes(candidate.name) +
      utf8Bytes(candidate.type ?? ''),
    REQUEST_FRAMING_BYTES,
  );
}
export type AttachmentRefusal = 'folder' | 'too-large';
export type AttachmentBatchRefusal = 'too-many' | 'too-large';

/**
 * Which of the chosen files to send (C27). A folder or a file over the
 * per-file limit is refused alone and the others still go (lesson j). A batch
 * over the file count or the request size is refused whole before anything
 * is sent, since the daemon would refuse the request anyway and one request
 * keeps a failure from leaving half the files behind.
 */
export function planAttachments(candidates: readonly AttachmentCandidate[]): {
  send: number[];
  refused: { index: number; reason: AttachmentRefusal }[];
  batch: AttachmentBatchRefusal | null;
} {
  const send: number[] = [];
  const refused: { index: number; reason: AttachmentRefusal }[] = [];
  candidates.forEach((candidate, index) => {
    if (candidate.directory) refused.push({ index, reason: 'folder' });
    else if (candidate.size > ATTACHMENT_LIMITS.fileBytes)
      refused.push({ index, reason: 'too-large' });
    else send.push(index);
  });
  if (send.length > ATTACHMENT_LIMITS.files) return { send: [], refused, batch: 'too-many' };
  // The request's framing counts too, so the daemon never answers 413 to a batch shown as fine.
  const bytes = attachmentBodyBytes(send.map((index) => candidates[index]!));
  if (bytes > ATTACHMENT_LIMITS.requestBytes) return { send: [], refused, batch: 'too-large' };
  return { send, refused, batch: null };
}

const NAME_SHOWN = 40;
const NAMES_SHOWN = 3;

function shortName(name: string): string {
  const points = Array.from(name.replace(/[\p{C}\s]+/gu, ' ').trim());
  return points.length > NAME_SHOWN
    ? `${points.slice(0, NAME_SHOWN - 1).join('')}…`
    : points.join('');
}

function nameList(names: readonly string[]): string {
  const shown = names.slice(0, NAMES_SHOWN).map(shortName).join(', ');
  const rest = names.length - NAMES_SHOWN;
  return rest > 0 ? `${shown} and ${rest} more` : shown;
}

/** One bounded line for what was not attached, or null when everything went. */
export function refusalText(
  refused: readonly { name: string; reason: AttachmentRefusal }[],
  batch: AttachmentBatchRefusal | null,
): string | null {
  if (batch === 'too-many') return ATTACHMENT_TEXT.tooMany;
  if (batch === 'too-large') return ATTACHMENT_TEXT.tooLarge;
  const large = refused.filter((r) => r.reason === 'too-large').map((r) => r.name);
  const folders = refused.filter((r) => r.reason === 'folder').map((r) => r.name);
  const parts: string[] = [];
  if (large.length > 0)
    parts.push(
      `Files over ${ATTACHMENT_LIMITS.fileBytes / MiB} MiB cannot be attached: ${nameList(large)}.`,
    );
  if (folders.length > 0) parts.push(`Folders cannot be attached: ${nameList(folders)}.`);
  return parts.length > 0 ? parts.join(' ') : null;
}

/**
 * The daemon's names are letters, marks, digits, `.`, `_`, `-` and spaces
 * (C26). Anything else in a reply is not inserted, so a path can never carry
 * a quote, a shell character or a line break into the draft.
 */
const SAFE_NAME = /^[\p{L}\p{M}\p{N}._-](?:[\p{L}\p{M}\p{N}._ -]*[\p{L}\p{M}\p{N}._-])?$/u;
const PREFIX = `${UPLOADS_DIR}/`;

/**
 * The text a reply's path becomes in the draft: relative and forward-slashed
 * as the daemon returns it, in double quotes when it holds a space. Null
 * when the path is not one safe name directly under `uploads/`.
 */
export function insertableAttachment(path: string): string | null {
  if (!path.startsWith(PREFIX)) return null;
  const name = path.slice(PREFIX.length);
  if (name === '.' || name === '..' || !SAFE_NAME.test(name)) return null;
  if (new TextEncoder().encode(name).length > ATTACHMENT_LIMITS.nameBytes) return null;
  return name.includes(' ') ? `"${path}"` : path;
}

/** The inserted text: the paths in order, then one space so typing goes on after them. */
export function attachmentText(paths: readonly string[]): string {
  return paths.length > 0 ? `${paths.join(' ')} ` : '';
}

/**
 * What a failed upload means. A 4xx is the daemon's refusal, and it removes
 * any file the request created (C26), so nothing was attached. Anything else,
 * a 5xx or a lost reply, may have left files behind.
 */
export function attachmentFailure(error: unknown): string {
  if (typeof error !== 'object' || error === null) return ATTACHMENT_TEXT.uncertain;
  const { status, code } = error as { status?: unknown; code?: unknown };
  if (typeof status !== 'number' || status < 400 || status >= 500) return ATTACHMENT_TEXT.uncertain;
  if (status === 413) return ATTACHMENT_TEXT.refusedSize;
  if (code === 'uploads_not_a_directory') return ATTACHMENT_TEXT.notAFolder;
  return ATTACHMENT_TEXT.refused;
}
