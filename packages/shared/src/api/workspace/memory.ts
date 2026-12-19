import { z } from 'zod';

/**
 * Project memory (application 28.87, memory and history M18a, SPEC §5
 * "Project memory" and §6). Local and SSH only: the profile access middleware
 * refuses these paths for a remote lease, and the connector has no row for
 * them.
 *
 * `GET /api/projects/:id/memory` lists every folder that holds the project's
 * auto memory now, labelled `shared`, `store` or `account`. `GET` and `PUT
 * /api/projects/:id/memory/:place/:name` read one file and replace the text of
 * one existing file. A place is named by an opaque id the list gave, a file by
 * its name, matched to a folder entry byte for byte. Request schemas are
 * strict. Reply schemas are plain objects, so a later additive field does not
 * break an older parser.
 */
export const PROJECT_MEMORY_FEATURE = { major: 28, minor: 87 } as const;

/** `files`: the most regular files one place lists. `readBytes`: the most bytes read or written. */
export const PROJECT_MEMORY_LIMITS = Object.freeze({ files: 256, readBytes: 262_144 });
/** The most folder entries one listing or name match reads. Past it the place says `cut`. */
export const PROJECT_MEMORY_SCAN_ENTRIES = 4_096;
/** The most entries listed by name as not shown. */
export const PROJECT_MEMORY_NOT_SHOWN_NAMES = 64;
/** The longest file name a request may carry, in UTF-16 units. */
export const PROJECT_MEMORY_NAME_UNITS = 1_024;

export const projectMemoryPlaceKindSchema = z.enum(['shared', 'store', 'account']);
export type ProjectMemoryPlaceKind = z.infer<typeof projectMemoryPlaceKindSchema>;

export const projectMemoryUnavailableReasonSchema = z.enum([
  'hashed',
  'bare',
  'no_main_worktree',
  'git_failed',
  'repository_missing',
]);
export type ProjectMemoryUnavailableReason = z.infer<typeof projectMemoryUnavailableReasonSchema>;

/** Why a file cannot be changed in Puddle, in this order. */
export const projectMemoryReadOnlyReasonSchema = z.enum([
  'cut',
  'not_utf8',
  'bom',
  'cr',
  'link',
  'not_md',
  'not_file',
  'busy',
]);
export type ProjectMemoryReadOnlyReason = z.infer<typeof projectMemoryReadOnlyReasonSchema>;

/** 22 base64url characters of a SHA-256: no path and nothing that turns back into one. */
export const projectMemoryPlaceIdSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/);

const memoryName = z.string().min(1).max(PROJECT_MEMORY_NAME_UNITS);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
/** A file's `mtimeMs`: negative for a file dated before 1970, so any finite number. */
const modified = z.number();

export const projectMemoryFileSchema = z.object({
  name: memoryName,
  size: z.number().int().nonnegative(),
  mtime_ms: modified,
});
export type ProjectMemoryFile = z.infer<typeof projectMemoryFileSchema>;

export const projectMemoryNotShownSchema = z.object({
  name: memoryName,
  kind: z.enum(['link', 'folder', 'other']),
});
export type ProjectMemoryNotShown = z.infer<typeof projectMemoryNotShownSchema>;

/**
 * One folder. `named_by_puddle` means only that Puddle's launch settings name
 * it for launches made while shared config is on, never that Claude writes
 * there (fact H10 is open). `busy` means a live Claude of a relevant account
 * may be using it, or Puddle could not tell, never that a session is known to
 * write there.
 */
export const projectMemoryPlaceSchema = z.object({
  id: projectMemoryPlaceIdSchema,
  kind: projectMemoryPlaceKindSchema,
  account_id: z.number().int().positive().nullable(),
  path: z.string().min(1).max(4_096),
  named_by_puddle: z.boolean(),
  busy: z.boolean(),
  files: z.array(projectMemoryFileSchema).max(PROJECT_MEMORY_LIMITS.files),
  not_shown: z.array(projectMemoryNotShownSchema).max(PROJECT_MEMORY_NOT_SHOWN_NAMES),
  not_shown_more: z.number().int().nonnegative(),
  cut: z.boolean(),
});
export type ProjectMemoryPlace = z.infer<typeof projectMemoryPlaceSchema>;

export const projectMemoryAgentSchema = z
  .object({
    agent_type: z.string(),
    state: z.enum(['found', 'unavailable']),
    reason: projectMemoryUnavailableReasonSchema.nullable(),
    places: z.array(projectMemoryPlaceSchema),
    refused: z.number().int().nonnegative(),
  })
  .superRefine((agent, ctx) => {
    if ((agent.reason === null) !== (agent.state === 'found'))
      ctx.addIssue({ code: 'custom', message: 'A reason is given exactly when unavailable.' });
    if (agent.state === 'unavailable' && agent.places.length > 0)
      ctx.addIssue({ code: 'custom', message: 'An unavailable agent lists no place.' });
  });
export type ProjectMemoryAgent = z.infer<typeof projectMemoryAgentSchema>;

export const projectMemoryListSchema = z.object({
  project_id: z.string(),
  shared_config: z.boolean(),
  agents: z.array(projectMemoryAgentSchema),
});
export type ProjectMemoryList = z.infer<typeof projectMemoryListSchema>;

const READ_ONLY_ORDER = projectMemoryReadOnlyReasonSchema.options;

export const projectMemoryFileReplySchema = z
  .object({
    place: projectMemoryPlaceIdSchema,
    name: memoryName,
    size: z.number().int().nonnegative(),
    mtime_ms: modified,
    text: z.string().nullable(),
    shown_bytes: z.number().int().nonnegative(),
    sha256: sha256.nullable(),
    read_only: z.array(projectMemoryReadOnlyReasonSchema),
    editable: z.boolean(),
  })
  .superRefine((reply, ctx) => {
    const order = reply.read_only.map((reason) => READ_ONLY_ORDER.indexOf(reason));
    if (order.some((at, i) => i > 0 && at <= order[i - 1]!))
      ctx.addIssue({ code: 'custom', message: 'Reasons are listed once each, in order.' });
    if (reply.editable !== (reply.read_only.length === 0))
      ctx.addIssue({ code: 'custom', message: 'A file is editable exactly when no reason holds.' });
    if (reply.editable && (reply.text === null || reply.sha256 === null))
      ctx.addIssue({ code: 'custom', message: 'An editable file carries its text and hash.' });
  });
export type ProjectMemoryFileReply = z.infer<typeof projectMemoryFileReplySchema>;

/** A lone UTF-16 surrogate. `isWellFormed` is ES2024, past this package's target. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export const projectMemoryWriteRequestSchema = z
  .object({ text: z.string(), expected_sha256: sha256 })
  .strict()
  .superRefine((body, ctx) => {
    const text = body.text;
    const issue = (message: string) => ctx.addIssue({ code: 'custom', path: ['text'], message });
    if (new TextEncoder().encode(text).length > PROJECT_MEMORY_LIMITS.readBytes)
      issue('The text is longer than 256 KiB.');
    if (LONE_SURROGATE.test(text)) issue('The text holds a broken character.');
    if (text.includes('\r')) issue('The text holds a carriage return.');
    if (text.startsWith('﻿')) issue('The text starts with a byte order mark.');
  });
export type ProjectMemoryWriteRequest = z.infer<typeof projectMemoryWriteRequestSchema>;

export const projectMemoryWriteReplySchema = z.object({
  size: z.number().int().nonnegative(),
  mtime_ms: modified,
  sha256,
});
export type ProjectMemoryWriteReply = z.infer<typeof projectMemoryWriteReplySchema>;

/** Every project memory error code with its status. */
export const PROJECT_MEMORY_ERRORS = Object.freeze({
  memory_changed: { status: 409 },
  memory_busy: { status: 409 },
  memory_read_only: { status: 409 },
  memory_unavailable: { status: 503 },
} as const);

/** What the view says when a project's key cannot be made. None says where Claude writes. */
export const PROJECT_MEMORY_UNAVAILABLE_LINES: Readonly<
  Record<ProjectMemoryUnavailableReason, string>
> = Object.freeze({
  hashed:
    "Puddle cannot find this project's memory folder: the project's path is too long for a folder name Puddle can work out.",
  bare: "Puddle cannot find this project's memory folder: it is a bare repository, with no working folder to name a memory folder after.",
  no_main_worktree:
    "Puddle cannot find this project's memory folder: its main working folder cannot be located (a bare repository, a submodule or a separate git folder).",
  git_failed:
    "Puddle cannot find this project's memory folder: git did not answer where this project's repository starts.",
  repository_missing:
    "Puddle cannot find this project's memory folder: the project's folder is not on disk.",
});
