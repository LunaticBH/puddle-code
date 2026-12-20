/**
 * Links in Claude's prose that name an artifact on claude.ai (chat-mode C19,
 * roadmap 3.7). Two shapes are recognised: `https://claude.ai/artifact/<id>`
 * and `https://claude.ai/code/artifact/<uuid>`. Both are the surveyed shapes
 * of fact R23, unconfirmed against a real Claude Code session. Only https on
 * the exact host `claude.ai`, with no user, password or port, counts. The card
 * opens a canonical address built from the id, never the link as written.
 *
 * Shared because the chat's artifact cards and the daemon's archive writer
 * (memory and history M2) must tell the two shapes apart the same way. The
 * matcher is not a wire shape. The artifact chat schemas below are.
 */
import { z } from 'zod';
import { sessionSchema } from './agents/sessions.js';
import { rowId } from './common.js';

export interface ArtifactLink {
  kind: 'artifact' | 'code';
  id: string;
  url: string;
}

/** Cards shown under one block of prose at most. */
export const ARTIFACT_CARD_LIMIT = 8;

const ARTIFACT_PATH = /^\/artifact\/([A-Za-z0-9_-]{1,128})\/?$/;
const CODE_ARTIFACT_PATH =
  /^\/code\/artifact\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\/?$/;

export function artifactLinkOf(href: string): ArtifactLink | null {
  // The raw link must already be an absolute https address on the host, so a
  // relative link or another scheme never reaches the URL parser's repairs.
  if (!/^https:\/\/claude\.ai\//i.test(href)) return null;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'claude.ai' ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== ''
  )
    return null;
  const artifact = ARTIFACT_PATH.exec(url.pathname);
  if (artifact?.[1]) {
    return {
      kind: 'artifact',
      id: artifact[1],
      url: `https://claude.ai/artifact/${artifact[1]}`,
    };
  }
  const code = CODE_ARTIFACT_PATH.exec(url.pathname);
  if (code?.[1]) {
    const id = code[1].toLowerCase();
    return { kind: 'code', id, url: `https://claude.ai/code/artifact/${id}` };
  }
  return null;
}

/**
 * `POST /api/projects/:id/artifacts/chats` (application 28.88, artifacts and
 * schedules A3, SPEC §6). Local and SSH only: the profile access middleware
 * refuses it for a remote lease and the connector has no row for it. One
 * validated request starts a new chat on a chosen account whose first message
 * asks Claude to publish, republish, update or save the live page of one
 * artifact. Puddle itself never publishes, reads or updates an artifact.
 *
 * - `publish`: a row with no link. `link` must be absent.
 * - `republish`: a new artifact from the local file. `link` is the row's
 *   current link, checked with `artifactLinkOf` and never put in the prompt.
 * - `update` and `save-live`: the publisher's own link, never a Claude app
 *   link (`kind: 'artifact'`).
 */
export const ARTIFACT_CHAT_FEATURE = { major: 28, minor: 88 } as const;

export const ARTIFACT_CHAT_LIMITS = Object.freeze({
  /** The artifact's title, in UTF-16 units: the session title adds at most 16. */
  titleChars: 160,
  /** The local file, relative to the worktree, in UTF-16 units. */
  fileChars: 1_024,
  /** The worktree's absolute path, in UTF-16 units. */
  worktreeChars: 4_096,
  /** The link, in UTF-16 units. */
  linkChars: 2_048,
  /** The largest source Claude Code publishes, 16 MiB. */
  fileBytes: 16 * 1024 * 1024,
});

/** The local file types Claude Code publishes, compared without case. */
export const ARTIFACT_SOURCE_EXTENSIONS = Object.freeze(['.html', '.htm', '.md'] as const);

export const artifactChatModeSchema = z.enum(['publish', 'republish', 'update', 'save-live']);
export type ArtifactChatMode = z.infer<typeof artifactChatModeSchema>;

/**
 * No control character: the title goes into a session title and a prompt
 * line, and the URL parser would silently drop a tab or line break in a link.
 */
// eslint-disable-next-line no-control-regex -- control characters are exactly what is refused.
const NO_CONTROLS = /^[^\u0000-\u001f\u007f-\u009f]*$/;

/** Whether `text` holds a character the route refuses in a title, file or link. */
export function hasArtifactChatControl(text: string): boolean {
  return !NO_CONTROLS.test(text);
}

export const artifactChatSchema = z.strictObject({
  mode: artifactChatModeSchema,
  /** A registered worktree of the project, as an absolute path. */
  worktree: z.string().min(1).max(ARTIFACT_CHAT_LIMITS.worktreeChars),
  /** The local file, `/` separated and relative to the worktree. */
  file: z.string().min(1).max(ARTIFACT_CHAT_LIMITS.fileChars).regex(NO_CONTROLS),
  account_id: rowId,
  title: z.string().min(1).max(ARTIFACT_CHAT_LIMITS.titleChars).regex(NO_CONTROLS),
  /** Checked with `artifactLinkOf`. The prompt holds only its canonical address. */
  link: z.string().min(1).max(ARTIFACT_CHAT_LIMITS.linkChars).regex(NO_CONTROLS).optional(),
});
export type ArtifactChatRequest = z.infer<typeof artifactChatSchema>;

/** 201: the new chat, as the session list shows it. */
export const artifactChatReplySchema = z.object({ session: sessionSchema });
export type ArtifactChatReply = z.infer<typeof artifactChatReplySchema>;

/** `details.reason` of 400 `invalid_artifact_file`. */
export const artifactFileRefusalSchema = z.enum([
  'outside',
  'link',
  'missing',
  'not_file',
  'type',
  'too_large',
]);
export type ArtifactFileRefusal = z.infer<typeof artifactFileRefusalSchema>;

/** `details.reason` of 400 `invalid_artifact_link`. */
export const artifactLinkRefusalSchema = z.enum([
  'required',
  'not_artifact',
  'claude_app',
  'unexpected',
]);
export type ArtifactLinkRefusal = z.infer<typeof artifactLinkRefusalSchema>;

/** `details.reason` of 409 `folder_trust_required`. */
export const artifactFolderTrustRefusalSchema = z.enum(['no_source', 'busy']);
export type ArtifactFolderTrustRefusal = z.infer<typeof artifactFolderTrustRefusalSchema>;

/** The artifacts among `hrefs`, each once, in order, at most the card limit. */
export function artifactLinksIn(hrefs: Iterable<string>): ArtifactLink[] {
  const found = new Map<string, ArtifactLink>();
  for (const href of hrefs) {
    if (found.size >= ARTIFACT_CARD_LIMIT) break;
    const link = artifactLinkOf(href);
    if (link && !found.has(link.url)) found.set(link.url, link);
  }
  return Array.from(found.values());
}
