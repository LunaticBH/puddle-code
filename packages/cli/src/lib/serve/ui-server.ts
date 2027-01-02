import { SshBandwidth } from './ssh-bandwidth.js';
import { randomUUID } from 'node:crypto';
import { createServer, type Server, type ServerOptions } from 'node:http';
import {
  browserBootstrapSchema,
  frontendRefreshRequestSchema,
  frontendStatusQuerySchema,
  proxyGrantRequestSchema,
} from '@puddle/shared';
import type { ConnectionAuthority } from '../auth/connection-authority.js';
import { startLauncher } from '../auth/launcher.js';
import { clientHome } from '../paths.js';
import { CliError } from '../types.js';
import { BrowserAuthority } from './browser-authority.js';
import { exactOrigin, fail, json, readJson } from './http-auth.js';
import { handleLocalSync, type LocalSyncOptions } from './local-sync.js';
import { createStaticHandler } from './static.js';
import { handleProxy, proxyPrefix } from './proxy-gateway.js';
import {
  ProxySocketTracker,
  proxyRequest,
  proxyUpgrade,
  refuse,
  type ProxyTarget,
} from './proxy.js';
import { WsBridge } from './ws-bridge.js';
import type { RemoteAccessControl } from '../host/remote-access.js';
import { remoteAccessHandler } from './remote-access.js';
import { checkRemoteRegistration } from './remote-registration.js';
import { fileManagerHandler } from './file-manager.js';
import type { LocalFileManager } from '../host/file-manager.js';
import type { FrontendHostUpdates } from '../host/updates/frontend.js';
import { hostUpdatesHandler } from './host-updates.js';
import type { FrontendShutdown } from '../host/shutdown/engine.js';
import { shutdownHandler } from './shutdown.js';

export interface UiServerOptions {
  assetsDir: string;
  port?: number;
  strictPort?: boolean;
  avoidPort?: number;
  target: ProxyTarget;
  bulkTarget?: (primary: ProxyTarget) => ProxyTarget;
  authority: ConnectionAuthority;
  /** Stable target identity, independent of tunnel/local port changes. */
  identity: string;
  authHome?: string;
  /** Vite fronts this same gateway at its own listener port. */
  browserPort?: number;
  refreshId?: string;
  control?: { onRefresh: (refreshId: string) => void };
  /**
   * A Windows launcher `shutdown` request (see startLauncher) invokes this.
   * Without it the request is refused, as it is on every other platform.
   */
  onShutdownRequest?: () => void;
  localSync?: LocalSyncOptions;
  remoteAccess?: RemoteAccessControl;
  fileManager?: LocalFileManager;
  hostUpdates?: FrontendHostUpdates;
  /** Shut down for the actual local or SSH target only (fork 67). */
  shutdown?: FrontendShutdown;
  /** Node server options, for tests that shorten its timers. */
  http?: Pick<ServerOptions, 'requestTimeout' | 'connectionsCheckingInterval'>;
}
export interface UiServer {
  port: number;
  origin: string;
  nonce: string;
  launcherPath: string;
  createInvitation(): string;
  setTarget(target: ProxyTarget): void;
  close(): Promise<void>;
}
export const DEFAULT_UI_PORT = 7433;
const MAX_PORT_PROBES = 50;

export async function startUiServer(opts: UiServerOptions): Promise<UiServer> {
  const target = { ...opts.target };
  const authority = opts.authority;
  const bulk = () => opts.bulkTarget?.(target) ?? target;
  const tracker = new ProxySocketTracker();
  const bandwidth = opts.identity === 'local' ? undefined : new SshBandwidth();
  const serveStatic = createStaticHandler(opts.assetsDir);
  const handleRemoteAccess = remoteAccessHandler(opts.remoteAccess);
  const handleHostUpdates = hostUpdatesHandler(opts.hostUpdates);
  const handleShutdown = shutdownHandler(opts.shutdown);
  const handleFileManager = fileManagerHandler(
    opts.identity === 'local' ? opts.fileManager : undefined,
  );
  const nonce = randomUUID();
  let origin = '';
  let proxyOrigin = '';
  let browsers: BrowserAuthority;
  let refreshing: string | null = null;
  const server = createServer(opts.http ?? {}, (req, res) => {
    res.setHeader('x-puddle-frontend', nonce);
    // Existing launchers must still be able to verify a replacement frontend.
    res.setHeader('x-puddle-cockpit', nonce);
    res.setHeader('referrer-policy', 'no-referrer');
    void (async () => {
      if (!browsers) return fail(res, 503, 'upstream_unavailable');
      if (req.headers.host === new URL(proxyOrigin).host)
        return handleProxy(req, res, proxyOrigin, browsers, authority, target, bulk, bandwidth);
      if (!exactOrigin(req, origin, !['GET', 'HEAD'].includes(req.method ?? '')))
        return fail(res, 403, 'forbidden_origin');
      const url = new URL(req.url ?? '/', origin);
      // Existing browser tabs keep their authenticated control URLs after refresh.
      // Alias before dispatch so both spellings retain identical authority checks.
      if (url.pathname.startsWith('/cockpit/'))
        url.pathname = '/frontend/' + url.pathname.slice('/cockpit/'.length);
      if (url.pathname === '/frontend/bootstrap' && req.method === 'POST') {
        if (!exactOrigin(req, origin, true)) return fail(res, 403, 'forbidden_origin');
        const body = browserBootstrapSchema.parse(await readJson(req));
        const credential = browsers.exchange(body.invitation);
        return credential ? json(res, 200, { credential }) : fail(res, 401, 'browser_rejected');
      }
      if (url.pathname.startsWith('/proxy')) return fail(res, 404, 'not_found');
      const protectedPath =
        url.pathname === '/api' ||
        url.pathname.startsWith('/api/') ||
        url.pathname.startsWith('/frontend/');
      if (!protectedPath) {
        serveStatic(req, res);
        return;
      }
      const browser = browsers.authenticate(
        req.headers.authorization?.replace(/^Bearer /, '') ?? '',
      );
      if (!browser)
        return fail(res, 401, 'browser_rejected', 'Run puddle launch to authorise this browser.');
      const unbind = browsers.bind(browser, () => res.destroy());
      res.once('close', unbind);
      if (url.pathname === '/frontend/logout' && req.method === 'POST') {
        unbind();
        browsers.revoke(browser);
        return json(res, 200, { status: 'revoked' });
      }
      if (url.pathname === '/frontend/status' && req.method === 'GET') {
        if ([...url.searchParams.keys()].some((key) => url.searchParams.getAll(key).length > 1))
          return fail(res, 400, 'bad_request');
        const query = frontendStatusQuerySchema.parse(Object.fromEntries(url.searchParams));
        // Shut down (fork 67): a probe makes one establishment attempt for a stopped host.
        const shutdown = opts.shutdown ? await opts.shutdown.status(query.probe === '1') : {};
        if (!browsers.valid(browser)) return fail(res, 401, 'browser_rejected');
        return json(res, 200, {
          instance: nonce,
          refreshId: opts.refreshId ?? null,
          upstream: authority.state,
          ...shutdown,
        });
      }
      if (url.pathname === '/frontend/local-sync')
        return handleLocalSync(req, res, opts.localSync, () => browsers.valid(browser));
      if (url.pathname === '/frontend/file-manager')
        return handleFileManager(req, res, () => browsers.valid(browser));
      if (url.pathname === '/frontend/remote')
        return handleRemoteAccess(req, res, () => browsers.valid(browser));
      if (url.pathname === '/frontend/updates') {
        const cancellation = new AbortController();
        const cancel = () => cancellation.abort();
        const unbindUpdate = browsers.bind(browser, cancel);
        res.once('close', cancel);
        try {
          return await handleHostUpdates(
            req,
            res,
            () => browsers.valid(browser),
            cancellation.signal,
          );
        } finally {
          unbindUpdate();
          res.off('close', cancel);
        }
      }
      if (url.pathname === '/frontend/shutdown') {
        // The browser's request cancels the attempt only until the daemon accepts it.
        const cancellation = new AbortController();
        const cancel = () => cancellation.abort();
        const unbindShutdown = browsers.bind(browser, cancel);
        res.once('close', cancel);
        try {
          return await handleShutdown(req, res, () => browsers.valid(browser), cancellation.signal);
        } finally {
          unbindShutdown();
          res.off('close', cancel);
        }
      }
      if (url.pathname === '/frontend/remote/registration') {
        if (!opts.remoteAccess) return fail(res, 404, 'remote_controls_unavailable');
        return checkRemoteRegistration(req, res, () => browsers.valid(browser));
      }
      if (url.pathname === '/frontend/refresh' && req.method === 'POST') {
        if (!opts.control) return fail(res, 404, 'refresh_unavailable');
        const body = frontendRefreshRequestSchema.parse(await readJson(req));
        if (!browsers.valid(browser)) return fail(res, 401, 'browser_rejected');
        const first = refreshing === null;
        refreshing ??= body.refreshId;
        browsers.persist();
        json(res, 202, { status: 'refreshing', refreshId: refreshing, instance: nonce });
        if (first) setImmediate(() => opts.control?.onRefresh(refreshing!));
        return;
      }
      if (url.pathname === '/frontend/proxy-grant' && req.method === 'POST') {
        if (authority.state !== 'ready') return fail(res, 503, authority.state);
        const body = proxyGrantRequestSchema.parse(await readJson(req));
        if (!browsers.valid(browser)) return fail(res, 401, 'browser_rejected');
        const prefix = `/proxy/${body.session}/${body.port}/`;
        if (
          !body.path.startsWith('/') ||
          body.path.startsWith('//') ||
          body.path.includes('\\') ||
          /[\r\n]/.test(body.path)
        )
          return fail(res, 400, 'bad_request');
        const path = prefix + body.path.slice(1);
        if (!new URL(path, proxyOrigin).pathname.startsWith(prefix))
          return fail(res, 400, 'bad_request');
        const invitation = browsers.proxyInvite(browser, prefix, path);
        return json(res, 200, { url: `${proxyOrigin}${prefix}_puddle/enter#invite=${invitation}` });
      }
      if (!url.pathname.startsWith('/api/')) return fail(res, 404, 'not_found');
      if (authority.state !== 'ready') return fail(res, 503, authority.state);
      // Warm a separate connection in parallel with project restore. The first
      // request never waits for authentication, and no request is replayed.
      if (url.pathname.startsWith('/api/projects/')) bulk();
      const background =
        (req.method === 'GET' || url.pathname.endsWith('/upload')) &&
        /^\/api\/worktrees\/[^/]+\/(media|download|upload|diff|git-status|git-repositories|file|search|log|show|git-original)$/.test(
          url.pathname,
        );
      const destination = background ? bulk() : target;
      proxyRequest(
        req,
        res,
        destination,
        { authority, browsers, browser },
        { bandwidth, bulk: background },
      );
    })().catch(() => {
      if (!res.headersSent) fail(res, 400, 'bad_request');
      else res.destroy();
    });
  });
  // An export upload of many GiB may take longer than Node's five-minute default
  // to arrive over SSH (fork 87). headersTimeout still bounds the headers.
  server.requestTimeout = 0;
  server.on('upgrade', (req, socket, head) => {
    if (!browsers) return refuse(socket, 503, 'Unavailable');
    if (req.headers.host === new URL(proxyOrigin).host) {
      if (!exactOrigin(req, proxyOrigin, true)) return refuse(socket, 403, 'Forbidden');
      const prefix = proxyPrefix(new URL(req.url ?? '/', proxyOrigin).pathname);
      const browser = prefix && browsers.proxyBrowser(req.headers.cookie, prefix);
      if (!browser) return refuse(socket, 401, 'Unauthorized');
      if (authority.state !== 'ready') return refuse(socket, 503, 'Unavailable');
      try {
        proxyUpgrade(
          req,
          socket,
          head,
          bulk(),
          tracker,
          { authority, browsers, browser },
          bandwidth,
        );
      } catch {
        refuse(socket, 503, 'Unavailable');
      }
      return;
    }
    if (!exactOrigin(req, origin, true)) return refuse(socket, 403, 'Forbidden');
    if (req.url !== '/ws') return refuse(socket, 404, 'Not Found');
    bridge.upgrade(req, socket, head);
  });
  const port = await listen(
    server,
    opts.port ?? DEFAULT_UI_PORT,
    opts.strictPort ?? false,
    opts.avoidPort,
  );
  origin = `http://localhost:${opts.browserPort ?? port}`;
  proxyOrigin = `http://127.0.0.1:${opts.browserPort ?? port}`;
  const home = opts.authHome ?? clientHome();
  try {
    browsers = new BrowserAuthority(home, origin, opts.identity);
  } catch (err) {
    server.close();
    throw err;
  }
  const bridge = new WsBridge(browsers, authority, target, opts.identity !== 'local', bandwidth);
  const createInvitation = () =>
    `${origin}/${opts.identity === 'local' ? '' : `?host=${encodeURIComponent(opts.identity)}`}#invite=${browsers.invite()}`;
  const launcher = await startLauncher(home, `${opts.identity}:${origin}`, createInvitation, {
    ...(opts.onShutdownRequest !== undefined ? { onShutdown: opts.onShutdownRequest } : {}),
  });
  return {
    port,
    origin,
    nonce,
    launcherPath: launcher.path,
    createInvitation,
    setTarget(next) {
      target.host = next.host;
      target.port = next.port;
    },
    async close() {
      await launcher.close();
      browsers.close();
      bridge.close();
      tracker.destroyAll();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

/**
 * Windows has no privileged ports: EACCES there means a port inside a range
 * that Hyper-V, WSL or Docker reserved, which is as taken as EADDRINUSE.
 */
export function portTaken(
  code: string | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return code === 'EADDRINUSE' || (platform === 'win32' && code === 'EACCES');
}

async function listen(
  server: Server,
  startPort: number,
  strict: boolean,
  avoidPort?: number,
): Promise<number> {
  for (let probe = 0; probe < MAX_PORT_PROBES; probe += 1) {
    const port = startPort + probe;
    if (!strict && port === avoidPort) continue;
    const ok = await new Promise<boolean>((resolve, rejectListen) => {
      const onError = (err: NodeJS.ErrnoException) => {
        server.off('listening', onListening);
        if (portTaken(err.code)) resolve(false);
        else rejectListen(err);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve(true);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    });
    if (ok) return (server.address() as import('node:net').AddressInfo).port;
    if (strict) {
      throw new CliError(
        'port_in_use',
        `port ${startPort} is already in use`,
        'drop --port to let puddle pick the next free port',
      );
    }
  }
  throw new CliError(
    'port_in_use',
    `no free port found in ${startPort}–${startPort + MAX_PORT_PROBES - 1}`,
  );
}
