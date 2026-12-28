import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RequestTiming, requestTiming } from '../../../src/lib/transport/request-timing';
import { SshTraffic, readPriority, sshTraffic } from '../../../src/lib/transport/ssh-traffic';
import { api } from '../../../src/lib/transport/api';
import { fetchPreviewAsset } from '../../../src/features/editor/previews/preview-assets';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (key === 'puddle.host' ? 'ssh-host' : 'token'),
  });
  requestTiming.reset();
  sshTraffic.interaction();
  vi.advanceTimersByTime(350);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('dispatches project restore first, waits for replay and sidebar bodies, then fetches media', async () => {
  const seen: string[] = [];
  const session = Promise.withResolvers<Response>();
  const sidebar = Promise.withResolvers<Response>();
  const fetcher = vi.fn(async (url: string) => {
    seen.push(url);
    if (url === '/api/projects/active') return session.promise;
    if (url === '/api/sessions') return sidebar.promise;
    return Response.json({});
  });
  vi.stubGlobal('fetch', fetcher);
  const media = fetchPreviewAsset('s', 'preview.png');
  const tree = api('GET', '/api/worktrees/s/tree');
  const sessions = api('GET', '/api/sessions');
  const active = api('GET', '/api/projects/active');
  const edit = api('PUT', '/api/explicit', {});
  await vi.advanceTimersByTimeAsync(500);
  expect(seen).toEqual(['/api/projects/active', '/api/explicit']);
  session.resolve(Response.json({}));
  await active;
  const replay = sshTraffic.attachingTerminal();
  await vi.advanceTimersByTimeAsync(400);
  expect(seen).toHaveLength(2);
  replay();
  await vi.advanceTimersByTimeAsync(0);
  expect(seen.slice(2)).toEqual(['/api/sessions', '/api/worktrees/s/tree']);
  sidebar.resolve(Response.json([]));
  await vi.advanceTimersByTimeAsync(0);
  await Promise.all([media, tree, sessions, edit]);
  expect(seen.at(-1)).toContain('/media?');
  expect(readPriority('/api/profiles/p/state')).toBe('restore');
});

it('uses real body rate, yields each range to terminal input, and checks the same file', async () => {
  const source = Uint8Array.from({ length: 15000 }, (_, i) => i % 251);
  const ranges: number[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, options: RequestInit) => {
      const headers = new Headers(options.headers);
      const [, a, b] = /bytes=(\d+)-(\d+)/.exec(headers.get('range')!)!;
      const start = Number(a);
      const end = Math.min(Number(b), source.length - 1);
      expect(headers.get('if-match')).toBe(start ? '"file"' : null);
      ranges.push(start);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      sshTraffic.interaction();
      return new Response(source.slice(start, end + 1), {
        status: 206,
        headers: {
          etag: '"file"',
          'content-range': `bytes ${start}-${end}/${source.length}`,
          'content-type': 'image/png',
        },
      });
    }),
  );
  const result = fetchPreviewAsset('s', 'preview.png');
  await vi.advanceTimersByTimeAsync(1100);
  expect(ranges).toEqual([0]);
  expect(requestTiming.link()).toBe('slow');
  await vi.runAllTimersAsync();
  const blob = await result;
  expect(blob.type).toBe('image/png');
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(source);
  expect(ranges).toEqual([0, 8192, 12288]);
});

it('cancels obsolete queued work and lets a fast connection run in parallel again', async () => {
  const timing = new RequestTiming();
  const traffic = new SshTraffic(timing);
  const attached = traffic.attachingTerminal();
  const abort = new AbortController();
  const work = vi.fn(async () => {});
  const cancelled = traffic.run('sidebar', abort.signal, work);
  abort.abort();
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
  expect(work).not.toHaveBeenCalled();
  const done = timing.start();
  vi.advanceTimersByTime(20);
  done(65536);
  expect(timing.link()).toBe('fast');
  expect(timing.mediaBytes()).toBe(1024 * 1024);
  const hold = Promise.withResolvers<void>();
  const starts = vi.fn(() => hold.promise);
  const reads = Array.from({ length: 5 }, () => traffic.run('media', undefined, starts));
  await vi.advanceTimersByTimeAsync(0);
  expect(starts).toHaveBeenCalledTimes(4);
  hold.resolve();
  await Promise.all(reads);
  attached();
  vi.advanceTimersByTime(60001);
  expect(timing.link()).toBe('unknown');
});

it('limits background work at 267 ms RTT and adapts again after recovery and congestion', async () => {
  const timing = new RequestTiming();
  const sample = (duration: number, bytes = 0) => {
    const done = timing.start();
    vi.advanceTimersByTime(duration);
    done(bytes);
  };
  sample(267);
  expect(timing.link()).toBe('slow');
  expect(timing.mediaBytes()).toBe(4096);
  const traffic = new SshTraffic(timing);
  const hold = Promise.withResolvers<void>();
  const start = vi.fn(() => hold.promise);
  const batch = Array.from({ length: 4 }, () => traffic.run('sidebar', undefined, start));
  await vi.advanceTimersByTimeAsync(0);
  expect(start).toHaveBeenCalledTimes(2);
  sample(536, 4096);
  expect(timing.link()).toBe('slow');
  sample(30, 65536);
  expect(timing.link()).toBe('fast');
  hold.resolve();
  await Promise.all(batch);
  sample(550);
  expect(timing.link()).toBe('slow');
});

it('accepts an older host’s full preview and rejects a changed file between ranges', async () => {
  const legacy = vi.fn(async () => new Response('complete'));
  vi.stubGlobal('fetch', legacy);
  const preview = fetchPreviewAsset('s', 'legacy.png');
  await vi.runAllTimersAsync();
  expect(await (await preview).text()).toBe('complete');
  expect(legacy).toHaveBeenCalledTimes(1);
  const range = (start: number, tag: string) =>
    new Response('abc', {
      status: 206,
      headers: { etag: tag, 'content-range': `bytes ${start}-${start + 2}/6` },
    });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValueOnce(range(0, '"first"')).mockResolvedValueOnce(range(3, '"second"')),
  );
  const rejected = expect(fetchPreviewAsset('s', 'changed.png')).rejects.toThrow('Media changed');
  await vi.runAllTimersAsync();
  await rejected;
});

it('displays an optional preview before completing ranges and never mixes it into the original', async () => {
  const preview = vi.fn();
  const headers = { 'content-type': 'image/png', etag: '"1"' };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      new Response('abc', {
        status: 206,
        headers: { ...headers, 'content-range': 'bytes 0-2/6', 'x-puddle-thumbnail': 'jpeg' },
      }),
    )
    .mockResolvedValueOnce(new Response('hint', { headers: { 'content-type': 'image/jpeg' } }))
    .mockImplementationOnce(async () => {
      expect(preview).toHaveBeenCalledOnce();
      return new Response('def', {
        status: 206,
        headers: { ...headers, 'content-range': 'bytes 3-5/6' },
      });
    });
  vi.stubGlobal('fetch', fetcher);
  const data = fetchPreviewAsset('s', 'file.png', undefined, undefined, preview);
  await vi.runAllTimersAsync();
  expect(await (await data).text()).toBe('abcdef');
  expect(fetcher.mock.calls[1]![0]).toContain('&thumbnail=1');
});
