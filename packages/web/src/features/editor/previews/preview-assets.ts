import { previewAssetResponseSchema } from '@puddle/shared';
import { api, apiFetchRaw } from '../../../lib/transport/api';
import { browserTransport, type BrowserTransport } from '../../../lib/transport/browser-transport';
import { sshTraffic, overSsh } from '../../../lib/transport/ssh-traffic';
import { requestTiming } from '../../../lib/transport/request-timing';
import { tokenStore } from '../../../lib/transport/auth';
import { rootParam } from '../../../lib/queries/worktree-queries';

/** Asset bytes never enter an element URL with credentials attached. */
export async function fetchPreviewAsset(
  session: string,
  path: string,
  root?: string,
  signal?: AbortSignal,
  onPreview?: (blob: Blob) => void,
): Promise<Blob> {
  const query = `path=${encodeURIComponent(path)}${rootParam(root)}`;
  const transport = browserTransport();
  if (!transport) {
    const url = `/api/worktrees/${session}/media?${query}`;
    if (overSsh()) return sshAsset(url, signal, onPreview);
    return (await apiFetchRaw('GET', url, { signal })).blob();
  }
  return queuedAsset(transport, async () => {
    // Queued work must never follow the singleton transport onto another host.
    if (browserTransport() !== transport) throw new Error('Preview host changed');
    const asset = previewAssetResponseSchema.parse(
      await api('GET', `/api/worktrees/${session}/preview-asset?${query}`, undefined, signal),
    );
    return new Blob([Uint8Array.from(atob(asset.data), (char) => char.charCodeAt(0))], {
      type: asset.mime,
    });
  });
}

const queues = new WeakMap<BrowserTransport, { active: number; waiting: Array<() => void> }>();

/** Leave room for tree, status and terminal requests even on image-heavy pages. */
async function queuedAsset(transport: BrowserTransport, read: () => Promise<Blob>): Promise<Blob> {
  let queue = queues.get(transport);
  if (!queue) {
    queue = { active: 0, waiting: [] };
    queues.set(transport, queue);
  }
  if (queue.waiting.length >= 128) throw new Error('Too many preview assets');
  if (queue.active >= 2) await new Promise<void>((resolve) => queue.waiting.push(resolve));
  else queue.active += 1;
  try {
    return await read();
  } finally {
    const next = queue.waiting.shift();
    if (next) next();
    else queue.active -= 1;
  }
}

// Re-enter scheduling after each chunk so a large video cannot fill the
// tunnel ahead of a new terminal. Older servers ignore Range and send 200.
async function sshAsset(
  url: string,
  signal?: AbortSignal,
  onPreview?: (blob: Blob) => void,
): Promise<Blob> {
  const token = tokenStore.get();
  const parts: Blob[] = [];
  let offset = 0;
  let total: number | undefined;
  let tag: string | null = null;
  let preview = false;
  do {
    await sshTraffic.run('media', signal, async () => {
      if (browserTransport() || tokenStore.get() !== token) throw new Error('Preview host changed');
      if (preview && tag && onPreview) {
        preview = false;
        try {
          const response = await apiFetchRaw('GET', url + '&thumbnail=1', {
            signal,
            headers: { 'if-match': tag, range: 'bytes=0-24575' },
          });
          if (response.status === 200 && response.headers.get('content-type') === 'image/jpeg') {
            const hint = await response.blob();
            if (hint.size && hint.size <= 24576 && !signal?.aborted) onPreview(hint);
          } else await response.body?.cancel();
        } catch {
          signal?.throwIfAborted();
        }
        return;
      }
      const end = offset + requestTiming.mediaBytes() - 1;
      const observed = requestTiming.start();
      const response = await apiFetchRaw('GET', url, {
        signal,
        headers: { range: `bytes=${offset}-${end}`, ...(tag ? { 'if-match': tag } : {}) },
      });
      const blob = await response.blob();
      observed(blob.size);
      if (response.status === 200 && offset === 0) {
        total = blob.size;
      } else {
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
          response.headers.get('content-range') ?? '',
        );
        const current = response.headers.get('etag');
        if (
          response.status !== 206 ||
          !range ||
          !current ||
          (tag && current !== tag) ||
          Number(range[1]) !== offset ||
          Number(range[2]) !== offset + blob.size - 1 ||
          !blob.size ||
          Number(range[2]) > end ||
          Number(range[2]) >= Number(range[3]) ||
          (total !== undefined && total !== Number(range[3]))
        )
          throw new Error('Media changed while loading');
        preview =
          !offset &&
          !!onPreview &&
          requestTiming.link() !== 'fast' &&
          response.headers.get('x-puddle-thumbnail') === 'jpeg';
        tag = current;
        total = Number(range[3]);
      }
      parts.push(blob);
      offset += blob.size;
    });
  } while (offset !== total);
  return parts.length === 1 ? parts[0]! : new Blob(parts, { type: parts[0]!.type });
}
