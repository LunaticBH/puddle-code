import {
  errorResponseSchema,
  HISTORY_ARCHIVE_PART_HEADER,
  historyImportSchema,
  type HistoryArchiveListResponse,
  type HistoryArchivePage,
  type HistoryImport,
  type HistoryImportResponse,
  type HistoryImportsResponse,
} from '@puddle/shared';
import { api, ApiError, apiFetchRaw } from '../../../lib/transport/api';
import { browserTransport } from '../../../lib/transport/browser-transport';
import { sendUpload } from '../../../lib/transport/upload';
import { filenameFromDisposition } from '../../../lib/queries/worktree-queries';
import type { ListQuery } from './list-controller';
import type { Range, RangeReply } from './ranges';

/**
 * The archive's requests (application 28.77/28.78). Every one is local and
 * SSH only: the views are hidden on a remote transport, and the raw replies
 * go through `apiFetchRaw`, which refuses one too. The daemon-free UI preview
 * answers through its installed transport, as `uploadAttachments` does.
 */

const history = (profile: string) => `/api/profiles/${profile}/history`;

function search(values: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

export function listChats(
  profile: string,
  query: ListQuery,
  signal: AbortSignal,
): Promise<HistoryArchiveListResponse> {
  return api('GET', `${history(profile)}/archive${search({ ...query })}`, undefined, signal);
}

export interface PageQuery {
  from?: number;
  before?: number;
  part?: number;
}

export function readPage(
  profile: string,
  uuid: string,
  query: PageQuery,
  signal: AbortSignal,
): Promise<HistoryArchivePage> {
  return api(
    'GET',
    `${history(profile)}/archive/${uuid}${search({ ...query })}`,
    undefined,
    signal,
  );
}

async function raw(path: string, signal: AbortSignal): Promise<Response> {
  const transport = browserTransport();
  const res =
    transport && import.meta.env.MODE === 'ui-preview'
      ? await transport.request('GET', path, undefined, signal)
      : await apiFetchRaw('GET', path, { signal });
  if (!res.ok) {
    const parsed = errorResponseSchema.safeParse(await res.json().catch(() => null));
    throw new ApiError(
      res.status,
      parsed.success ? parsed.data.error.code : 'unknown',
      parsed.success ? parsed.data.error.message : `GET ${path} failed with ${res.status}`,
    );
  }
  return res;
}

/** One `block` range's bytes, with the kind of part the host says it lies in. */
export async function readRange(
  profile: string,
  uuid: string,
  range: Range,
  signal: AbortSignal,
): Promise<RangeReply> {
  const res = await raw(
    `${history(profile)}/archive/${uuid}/block${search({ offset: range.offset, length: range.length })}`,
    signal,
  );
  return {
    bytes: new Uint8Array(await res.arrayBuffer()),
    part: res.headers.get(HISTORY_ARCHIVE_PART_HEADER),
  };
}

/** A recovered artifact as a file to save, never shown inside Puddle. */
export async function readArtifact(
  profile: string,
  uuid: string,
  number: number,
  signal?: AbortSignal,
): Promise<{ blob: Blob; filename: string }> {
  const res = await raw(
    `${history(profile)}/archive/${uuid}/artifacts/${number}`,
    signal ?? new AbortController().signal,
  );
  return {
    blob: await res.blob(),
    filename: filenameFromDisposition(
      res.headers.get('content-disposition'),
      `artifact-${number}.txt`,
    ),
  };
}

export function listImports(profile: string): Promise<HistoryImportsResponse> {
  return api('GET', `${history(profile)}/imports`);
}

export function getImport(profile: string, id: string): Promise<HistoryImportResponse> {
  return api('GET', `${history(profile)}/imports/${id}`);
}

export function cancelImport(profile: string, id: string): Promise<void> {
  return api('DELETE', `${history(profile)}/imports/${id}`);
}

export async function sendImport(
  profile: string,
  form: FormData,
  signal: AbortSignal,
  progress: (sent: number, total: number) => void,
): Promise<HistoryImport> {
  const res = await sendUpload('POST', `${history(profile)}/imports`, form, {
    signal,
    onProgress: progress,
  });
  return acceptedImport(await res.json());
}

/**
 * The 202 reply's import. A body that is not one (a proxy cut it, say) throws
 * a parse error, not an `ApiError`, so the store treats it as a lost reply and
 * looks: the host may have taken the upload.
 */
export function acceptedImport(body: unknown): HistoryImport {
  return historyImportSchema.parse(body);
}
