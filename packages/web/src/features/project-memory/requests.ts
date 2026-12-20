import {
  projectMemoryFileReplySchema,
  projectMemoryListSchema,
  projectMemoryWriteReplySchema,
  type ProjectMemoryFileReply,
  type ProjectMemoryList,
  type ProjectMemoryWriteReply,
  type ProjectMemoryWriteRequest,
} from '@puddle/shared';
import { api } from '../../lib/transport/api';

/**
 * The three memory requests (application `PROJECT_MEMORY_FEATURE`, memory and
 * history M18a). Each takes an injected `call`, `api` by default, so a test
 * passes a stub. A reply that does not parse throws: the view shows it as a
 * failed read, never as part of a list.
 */
export type MemoryCall = typeof api;

/** A file's path. The place id and the name always travel through `encodeURIComponent`. */
export function memoryFilePath(projectId: string, placeId: string, name: string): string {
  return `/api/projects/${projectId}/memory/${encodeURIComponent(placeId)}/${encodeURIComponent(name)}`;
}

export async function listProjectMemory(
  projectId: string,
  signal?: AbortSignal,
  call: MemoryCall = api,
): Promise<ProjectMemoryList> {
  const reply = await call<unknown>('GET', `/api/projects/${projectId}/memory`, undefined, signal);
  return projectMemoryListSchema.parse(reply);
}

export async function readMemoryFile(
  projectId: string,
  placeId: string,
  name: string,
  signal?: AbortSignal,
  call: MemoryCall = api,
): Promise<ProjectMemoryFileReply> {
  const path = memoryFilePath(projectId, placeId, name);
  return projectMemoryFileReplySchema.parse(await call<unknown>('GET', path, undefined, signal));
}

/**
 * Sends one write. It takes no signal: a sent write cannot be called back,
 * so nothing aborts it, and nothing sends it again.
 */
export async function writeMemoryFile(
  projectId: string,
  placeId: string,
  name: string,
  body: ProjectMemoryWriteRequest,
  call: MemoryCall = api,
): Promise<ProjectMemoryWriteReply> {
  const path = memoryFilePath(projectId, placeId, name);
  const sent = { text: body.text, expected_sha256: body.expected_sha256 };
  return projectMemoryWriteReplySchema.parse(await call<unknown>('PUT', path, sent));
}
