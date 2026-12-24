/**
 * The history worker's private messages (memory and history M3, roadmap D17).
 * They cross only the private IPC channel between puddled and its own worker
 * process (`serialization: 'advanced'`), so they are not part of the wire
 * protocol in `packages/shared`. Each is a small envelope with a version, and
 * any task data travels as a `v8.serialize` payload whose length is checked
 * against a named bound before it is posted and again when it arrives.
 * Envelopes are validated on both sides.
 */
import { deserialize, serialize } from 'node:v8';
import { z } from 'zod';
import {
  HISTORY_ERROR_CODES,
  HISTORY_ERROR_REASONS,
  HistoryError,
  isHistoryErrorReason,
} from '../errors.js';

export const HISTORY_WORKER_PROTOCOL = 1;

/** The largest task input or reply payload. A larger reply is an error, never cut. */
export const HISTORY_MESSAGE_BYTES = 4 * 1024 * 1024;
/** The largest progress payload. */
export const HISTORY_PROGRESS_BYTES = 4 * 1024;
/** Progress events are coalesced to at most one per this many milliseconds. */
export const HISTORY_PROGRESS_INTERVAL_MS = 250;

const payload = z.custom<Uint8Array>((value) => value instanceof Uint8Array);
const id = z.number().int().nonnegative();

const errorSchema = z
  .object({
    code: z.enum(HISTORY_ERROR_CODES),
    part: z.number().int().positive().max(1_000).optional(),
    limit: z
      .string()
      .regex(/^[a-zA-Z]{1,40}$/)
      .optional(),
    reason: z.enum(HISTORY_ERROR_REASONS).optional(),
  })
  .strict();

export type WireError = z.infer<typeof errorSchema>;

/** Host to worker. */
export const toWorkerSchema = z.discriminatedUnion('type', [
  z
    .object({
      v: z.literal(HISTORY_WORKER_PROTOCOL),
      type: z.literal('run'),
      id,
      task: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
      payload,
    })
    .strict(),
  z.object({ v: z.literal(HISTORY_WORKER_PROTOCOL), type: z.literal('cancel'), id }).strict(),
  z.object({ v: z.literal(HISTORY_WORKER_PROTOCOL), type: z.literal('close') }).strict(),
]);

/** Worker to host. */
export const fromWorkerSchema = z.discriminatedUnion('type', [
  z
    .object({
      v: z.literal(HISTORY_WORKER_PROTOCOL),
      type: z.literal('progress'),
      id,
      payload,
    })
    .strict(),
  z
    .object({
      v: z.literal(HISTORY_WORKER_PROTOCOL),
      type: z.literal('done'),
      id,
      payload,
      /** The worker ends after this reply, so the host sends it nothing more. */
      retiring: z.boolean(),
    })
    .strict(),
  z
    .object({
      v: z.literal(HISTORY_WORKER_PROTOCOL),
      type: z.literal('failed'),
      id,
      error: errorSchema,
      retiring: z.boolean(),
    })
    .strict(),
]);

export type ToWorker = z.infer<typeof toWorkerSchema>;
export type FromWorker = z.infer<typeof fromWorkerSchema>;

/** Serialises `value` and refuses it when it passes `limit` bytes. */
export function encodePayload(
  value: unknown,
  limit: number,
  code: 'history_worker_input_too_large' | 'history_worker_reply_too_large',
): Uint8Array {
  const bytes = serialize(value);
  if (bytes.byteLength > limit) throw new HistoryError(code);
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** Checks the bound before anything is deserialised. */
export function decodePayload(bytes: Uint8Array, limit: number): unknown {
  if (bytes.byteLength > limit) throw new HistoryError('history_worker_bad_message');
  return deserialize(bytes);
}

export function wireError(error: HistoryError): WireError {
  const out: WireError = { code: error.code };
  if (error.details.part !== undefined && Number.isInteger(error.details.part)) {
    out.part = error.details.part;
  }
  if (error.details.limit !== undefined && /^[a-zA-Z]{1,40}$/.test(error.details.limit)) {
    out.limit = error.details.limit;
  }
  const reason = error.details.reason;
  if (isHistoryErrorReason(reason)) out.reason = reason;
  return out;
}
