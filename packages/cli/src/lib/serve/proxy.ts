import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { Transform, type Duplex, type TransformCallback } from 'node:stream';
import type { SshBandwidth } from './ssh-bandwidth.js';
import { openAccess, type GatewayAccess } from './access.js';

/**
 * Where /api, /ws, and /proxy requests go: the daemon port locally, the SSH
 * tunnel's local end remotely. A mutable ref, not a value — a tunnel
 * reconnect that lands on a new local port repoints it without restarting
 * the UI server.
 */
export interface ProxyTarget {
  socketPath?: string;
  host: string;
  port: number;
}

/**
 * Hop-by-hop headers (RFC 7230 §6.1), same set as the daemon's tier-2 proxy.
 * Browser credentials and internal Puddle headers are removed separately;
 * only the current connection authority reaches the daemon (SPEC §2).
 */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/** Statuses that must not carry a body. */
function isBodylessStatus(status: number): boolean {
  return status === 204 || status === 304 || (status >= 100 && status < 200);
}

function forwardHeaders(req: IncomingMessage): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (
      value === undefined ||
      HOP_BY_HOP.has(name) ||
      name === 'authorization' ||
      name.startsWith('x-puddle-')
    )
      continue;
    if (name === 'cookie') {
      const cookie = stripPuddleCookies(String(value));
      if (cookie) out[name] = cookie;
    } else out[name] = value;
  }
  return out;
}

// Validate again after waiting. A revoked upload must never complete with a
// silently omitted chunk, and an expired response cannot reach its consumer.
function deliver(
  chunk: Buffer,
  cb: TransformCallback,
  valid: () => boolean,
  close: () => void,
  delay = 0,
) {
  const send = () => {
    if (valid()) cb(null, chunk);
    else {
      close();
      cb();
    }
  };
  if (delay) setTimeout(send, delay);
  else send();
}

/**
 * Verbatim HTTP forward to the target: `req.url` is the raw path + query,
 * never decoded or re-encoded; bodies stream both ways (SSE/chunked-safe).
 * A connect failure synthesises a 502 in the daemon's error envelope so the
 * web UI's ApiError path renders it; upstream statuses pass through as-is.
 */
export function proxyRequest(
  req: IncomingMessage,
  res: ServerResponse,
  target: ProxyTarget,
  access: GatewayAccess,
  options: { application?: boolean; bandwidth?: SshBandwidth; bulk?: boolean } = {},
): void {
  const resource = openAccess(access, () => res.destroy());
  const headers = forwardHeaders(req);
  headers.host = `127.0.0.1:${target.port}`;
  headers.authorization = `Bearer ${resource.token}`;
  headers['x-puddle-resource'] = resource.id;
  const generation = access.authority.generation;
  const bandwidth =
    !options.application && req.method === 'GET' && req.headers.accept === 'application/json'
      ? options.bandwidth
      : undefined;
  const started = performance.now();
  // Preserve explicit negotiation (quality weights, wildcards, identity exclusions).
  if (
    bandwidth &&
    /^(?:gzip|br|deflate|zstd)(?:,\s*(?:gzip|br|deflate|zstd))*$/i.test(
      req.headers['accept-encoding'] ?? '',
    ) &&
    bandwidth.takeFastRead(generation)
  )
    headers['accept-encoding'] = 'identity';
  if (options.application && applicationAuthorization(req.headers.authorization))
    headers['x-puddle-application-authorization'] = req.headers.authorization!;
  const upstream = httpRequest({
    socketPath: target.socketPath,
    host: target.host,
    port: target.port,
    method: req.method,
    path: req.url,
    headers,
  });

  upstream.on('response', (upstreamRes) => {
    if (!resource.valid()) {
      upstreamRes.destroy();
      res.destroy();
      return;
    }
    const headers = { ...upstreamRes.headers };
    for (const name of HOP_BY_HOP) delete headers[name];
    res.writeHead(upstreamRes.statusCode ?? 502, headers);
    if (isBodylessStatus(upstreamRes.statusCode ?? 0)) {
      res.end();
      upstreamRes.resume();
      return;
    }
    const sample =
      bandwidth &&
      upstreamRes.statusCode === 200 &&
      upstreamRes.headers['content-type']?.startsWith('application/json')
        ? bandwidth
        : undefined;
    const bulk = options.bulk && options.bandwidth;
    let delayed = false;
    let bytes = 0;
    if (bulk)
      upstreamRes.once('end', () => {
        if (
          !delayed &&
          upstreamRes.complete &&
          resource.valid() &&
          access.authority.generation === generation
        )
          bulk.delivery(bytes, started);
      });
    if (sample)
      upstreamRes.once('end', () => {
        if (upstreamRes.complete && resource.valid() && access.authority.generation === generation)
          sample.observe(
            generation,
            bytes,
            started,
            upstreamRes.headers['content-encoding'] === 'gzip',
          );
      });
    upstreamRes
      .pipe(
        new Transform({
          transform(chunk, _encoding, cb) {
            bytes += chunk.length;
            const delay = bulk && bulk.wait(chunk.length);
            if (delay) delayed = true;
            deliver(chunk, cb, resource.valid, () => res.destroy(), delay || 0);
          },
        }),
      )
      .pipe(res);
  });

  upstream.on('error', () => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(502, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        error: { code: 'upstream_unavailable', message: 'The puddle daemon is not reachable.' },
      }),
    );
  });

  // A dropped browser connection must not leak the upstream request.
  res.on('close', () => {
    upstream.destroy();
    resource.release();
  });
  req
    .pipe(
      new Transform({
        transform(chunk, _encoding, cb) {
          const delay = options.bulk && options.bandwidth?.wait(chunk.length);
          deliver(chunk, cb, resource.valid, () => res.destroy(), delay || 0);
        },
      }),
    )
    .pipe(upstream);
}

/**
 * Tracks live client↔upstream socket pairs so close() can tear them down —
 * outbound sockets opened via http.request are not covered by
 * server.closeAllConnections() (same rationale as the daemon's
 * proxy/sockets.ts).
 */
export class ProxySocketTracker {
  private readonly pairs = new Set<{ client: Duplex; upstream: Duplex }>();

  add(client: Duplex, upstream: Duplex): void {
    const pair = { client, upstream };
    this.pairs.add(pair);
    const drop = () => this.pairs.delete(pair);
    client.once('close', drop);
    upstream.once('close', drop);
  }

  destroyAll(): void {
    for (const { client, upstream } of this.pairs) {
      client.destroy();
      upstream.destroy();
    }
    this.pairs.clear();
  }
}

/**
 * Authenticated application WebSocket splice. The main frontend WebSocket
 * uses WsBridge instead. Preserve handshake headers while substituting
 * connection authority and stripping proxy credentials.
 */
export function proxyUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  target: ProxyTarget,
  tracker: ProxySocketTracker,
  access: GatewayAccess,
  bandwidth?: SshBandwidth,
): void {
  const resource = openAccess(access, () => socket.destroy());
  socket.once('close', resource.release);
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (value !== undefined && name !== 'authorization' && !name.startsWith('x-puddle-'))
      headers[name] = value;
  }
  headers.host = `127.0.0.1:${target.port}`;
  headers.authorization = `Bearer ${resource.token}`;
  headers['x-puddle-resource'] = resource.id;
  if (applicationAuthorization(req.headers.authorization))
    headers['x-puddle-application-authorization'] = req.headers.authorization!;
  const cookie = stripPuddleCookies(req.headers.cookie);
  if (cookie) headers.cookie = cookie;
  else delete headers.cookie;
  const upstreamReq = httpRequest({
    socketPath: target.socketPath,
    host: target.host,
    port: target.port,
    method: req.method,
    path: req.url,
    headers,
  });

  if (head.length > 0) socket.unshift(head);

  upstreamReq.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead: Buffer) => {
    if (!resource.valid()) {
      upstreamSocket.destroy();
      socket.destroy();
      return;
    }
    if (upstreamHead.length > 0) upstreamSocket.unshift(upstreamHead);
    socket.write(
      statusHead(101, upstreamRes.statusMessage || 'Switching Protocols', upstreamRes.headers),
    );
    tracker.add(socket, upstreamSocket);
    const teardown = () => {
      socket.destroy();
      upstreamSocket.destroy();
    };
    socket.once('close', teardown);
    upstreamSocket.once('close', teardown);
    socket.on('error', teardown);
    upstreamSocket.on('error', teardown);
    const gate = () =>
      new Transform({
        transform(chunk, _encoding, cb) {
          const delay = bandwidth?.wait(chunk.length);
          deliver(chunk, cb, resource.valid, () => teardown(), delay || 0);
        },
      });
    socket.pipe(gate()).pipe(upstreamSocket);
    upstreamSocket.pipe(gate()).pipe(socket);
  });

  // Upstream refused the upgrade with a plain HTTP response: relay and close.
  upstreamReq.on('response', (upstreamRes) => {
    const headers = { ...upstreamRes.headers };
    delete headers['transfer-encoding'];
    headers.connection = 'close';
    socket.write(
      statusHead(upstreamRes.statusCode ?? 502, upstreamRes.statusMessage ?? '', headers),
    );
    tracker.add(socket, upstreamRes.socket ?? socket);
    upstreamRes.pipe(socket);
  });
  socket.once('close', () => upstreamReq.destroy());
  upstreamReq.on('error', () => refuse(socket, 502, 'Bad Gateway'));
  upstreamReq.end();
}

function statusHead(
  status: number,
  message: string,
  headers: Record<string, string | string[] | undefined>,
): string {
  const lines = [`HTTP/1.1 ${status} ${message}`];
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${v}`);
  }
  return lines.join('\r\n') + '\r\n\r\n';
}

/** Reject a handshake with a minimal HTTP response, then close the socket. */
export function refuse(socket: Duplex, status: number, message: string): void {
  if (socket.writable) {
    socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }
  socket.destroy();
}

export function stripPuddleCookies(header: string | undefined): string | undefined {
  return (
    header
      ?.split(';')
      .filter((part) => !part.trim().split('=')[0]?.startsWith('puddle_'))
      .join(';')
      .trim() || undefined
  );
}

/** Recognisable Puddle credentials must never become application credentials. */
function applicationAuthorization(value: string | undefined): boolean {
  return !!value && !/^Bearer (?:cn_|br_|iv_|pg_)[a-f0-9]{64}$/i.test(value);
}
