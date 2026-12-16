import { errorResponseSchema } from '@puddle/shared';
import { ApiError, authHeaders } from './api';
import { clearToken } from './auth';
import { browserTransport } from './browser-transport';

/**
 * The part of `XMLHttpRequest` the sender uses, so a test can drive it. `fetch`
 * reports no upload progress, and an export upload can take hours, so this
 * one request goes through XHR. The browser streams each `File` in the form
 * from disk: nothing here reads a file.
 */
export interface UploadXhr {
  open(method: string, url: string): void;
  setRequestHeader(name: string, value: string): void;
  send(body: FormData): void;
  abort(): void;
  readonly status: number;
  readonly responseText: string;
  withCredentials: boolean;
  readonly upload: {
    onprogress:
      ((event: { loaded: number; total: number; lengthComputable: boolean }) => void) | null;
  };
  onload: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  ontimeout: (() => void) | null;
}

/**
 * The request was sent but no reply arrived (the connection dropped). The
 * host may have taken it: the caller looks with a read, and never sends the
 * upload again by itself.
 */
export class UploadLostError extends Error {
  constructor() {
    super('The connection ended before the host answered.');
    this.name = 'UploadLostError';
  }
}

function abortError(): DOMException {
  return new DOMException('The upload was cancelled', 'AbortError');
}

/**
 * Sends one multipart form with exactly the credentials `apiFetchRaw` sends
 * (the bearer header, same-origin cookies), reporting bytes sent. Resolves
 * with the reply when it is a success and throws `ApiError` for a refusal,
 * as `apiFetchRaw` does. A lost reply throws `UploadLostError`. Aborting the
 * signal aborts the request. The UI preview answers through its installed
 * transport, as `uploadAttachments` does, and reports the whole body sent
 * once it answered. A remote transport is refused, like every raw transfer.
 */
export async function sendUpload(
  method: string,
  path: string,
  body: FormData,
  options: {
    signal?: AbortSignal;
    onProgress?: (sent: number, total: number) => void;
    xhr?: () => UploadXhr;
  } = {},
): Promise<Response> {
  const { signal, onProgress } = options;
  if (signal?.aborted) throw abortError();
  const transport = browserTransport();
  if (transport) {
    if (import.meta.env.MODE !== 'ui-preview')
      throw new ApiError(403, 'remote_unavailable', 'Raw file transfers are unavailable remotely');
    const res = await transport.request(method, path, body, signal);
    if (res.ok) {
      const total = formBytes(body);
      onProgress?.(total, total);
    }
    return checked(res, method, path);
  }
  const make = options.xhr ?? (() => new XMLHttpRequest() as unknown as UploadXhr);
  const xhr = make();
  const res = await new Promise<Response>((resolve, reject) => {
    const onAbort = () => xhr.abort();
    const done = () => signal?.removeEventListener('abort', onAbort);
    xhr.open(method, path);
    for (const [name, value] of Object.entries(authHeaders())) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(event.loaded, event.total);
    };
    xhr.onload = () => {
      done();
      resolve(new Response(xhr.responseText, { status: xhr.status }));
    };
    xhr.onerror = xhr.ontimeout = () => {
      done();
      reject(new UploadLostError());
    };
    xhr.onabort = () => {
      done();
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    xhr.send(body);
  });
  return checked(res, method, path);
}

/** The sizes of the form's files, for the preview's one progress report. */
function formBytes(body: FormData): number {
  let total = 0;
  for (const [, value] of body.entries()) if (typeof value !== 'string') total += value.size;
  return total;
}

async function checked(res: Response, method: string, path: string): Promise<Response> {
  if (res.ok) return res;
  const parsed = errorResponseSchema.safeParse(await res.json().catch(() => null));
  if (parsed.success) {
    if (parsed.data.error.code === 'browser_rejected') clearToken();
    throw new ApiError(
      res.status,
      parsed.data.error.code,
      parsed.data.error.message,
      parsed.data.error.details,
    );
  }
  throw new ApiError(res.status, 'unknown', `${method} ${path} failed with ${res.status}`);
}
