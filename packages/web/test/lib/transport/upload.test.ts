import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '../../../src/lib/transport/api';
import { tokenStore } from '../../../src/lib/transport/auth';
import { sendUpload, UploadLostError, type UploadXhr } from '../../../src/lib/transport/upload';

/** A request the sender drives, recording what it was told. */
class FakeXhr implements UploadXhr {
  static last: FakeXhr | null = null;
  method = '';
  url = '';
  headers: Record<string, string> = {};
  body: unknown = undefined;
  aborted = false;
  status = 0;
  responseText = '';
  withCredentials = false;
  upload: UploadXhr['upload'] = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  constructor() {
    FakeXhr.last = this;
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name.toLowerCase()] = value;
  }
  send(body: unknown) {
    this.body = body;
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
  answer(status: number, body: unknown) {
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.onload?.();
  }
}

const store = new Map<string, string>();
beforeEach(() => {
  FakeXhr.last = null;
  store.clear();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  };
});
afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

const form = () => {
  const body = new FormData();
  body.append('account_id', '3');
  body.append('parts', new File(['zip'], 'a.zip'));
  return body;
};

describe('sendUpload', () => {
  it('sends the credentials apiFetchRaw sends, and the form as it is', async () => {
    tokenStore.set('browser-credential');
    const body = form();
    const reply = sendUpload('POST', '/api/profiles/p/history/imports', body, {
      xhr: () => new FakeXhr(),
    });
    const xhr = FakeXhr.last!;
    expect(xhr.method).toBe('POST');
    expect(xhr.url).toBe('/api/profiles/p/history/imports');
    expect(xhr.headers).toEqual({ authorization: 'Bearer browser-credential' });
    // Same-origin cookies go as they do for fetch's default; nothing cross-origin is asked for.
    expect(xhr.withCredentials).toBe(false);
    // The browser streams the form's files itself: the sender never reads them.
    expect(xhr.body).toBe(body);
    xhr.answer(202, { id: '0123456789abcdef' });
    const response = await reply;
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ id: '0123456789abcdef' });
  });

  it('sends no authorization header when signed out', async () => {
    const reply = sendUpload('POST', '/x', form(), { xhr: () => new FakeXhr() });
    expect(FakeXhr.last!.headers).toEqual({});
    FakeXhr.last!.answer(202, {});
    await reply;
  });

  it('reports the bytes sent as the browser sends them', async () => {
    const seen: Array<[number, number]> = [];
    const reply = sendUpload('POST', '/x', form(), {
      xhr: () => new FakeXhr(),
      onProgress: (sent, total) => seen.push([sent, total]),
    });
    const xhr = FakeXhr.last!;
    xhr.upload.onprogress?.({ loaded: 10, total: 100, lengthComputable: true });
    xhr.upload.onprogress?.({ loaded: 100, total: 100, lengthComputable: true });
    xhr.upload.onprogress?.({ loaded: 5, total: 0, lengthComputable: false });
    xhr.answer(202, {});
    await reply;
    expect(seen).toEqual([
      [10, 100],
      [100, 100],
    ]);
  });

  it('throws the host refusal as apiFetchRaw does', async () => {
    const reply = sendUpload('POST', '/x', form(), { xhr: () => new FakeXhr() });
    FakeXhr.last!.answer(409, {
      error: { code: 'history_import_running', message: 'An import of this profile is running' },
    });
    const error = await reply.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, code: 'history_import_running' });
  });

  it('clears the browser credential when the browser is rejected', async () => {
    tokenStore.set('browser-credential');
    const reply = sendUpload('POST', '/x', form(), { xhr: () => new FakeXhr() });
    FakeXhr.last!.answer(401, { error: { code: 'browser_rejected', message: 'no' } });
    await reply.catch(() => undefined);
    expect(tokenStore.get()).toBeNull();
  });

  it('calls a reply that never arrived lost, never a refusal', async () => {
    const reply = sendUpload('POST', '/x', form(), { xhr: () => new FakeXhr() });
    FakeXhr.last!.onerror?.();
    await expect(reply).rejects.toBeInstanceOf(UploadLostError);
  });

  it('aborts the request when its signal fires, and only then', async () => {
    const abort = new AbortController();
    const reply = sendUpload('POST', '/x', form(), {
      xhr: () => new FakeXhr(),
      signal: abort.signal,
    });
    expect(FakeXhr.last!.aborted).toBe(false);
    abort.abort();
    expect(FakeXhr.last!.aborted).toBe(true);
    await expect(reply).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('never opens a request for a signal that has already fired', async () => {
    const abort = new AbortController();
    abort.abort();
    const reply = sendUpload('POST', '/x', form(), {
      xhr: () => new FakeXhr(),
      signal: abort.signal,
    });
    await expect(reply).rejects.toMatchObject({ name: 'AbortError' });
    expect(FakeXhr.last).toBeNull();
  });
});
