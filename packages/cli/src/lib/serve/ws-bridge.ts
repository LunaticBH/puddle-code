import type { SshBandwidth } from './ssh-bandwidth.js';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import WebSocket, { WebSocketServer } from 'ws';
import { RedrawDecoder } from './redraw.js';
import { wsClientMessageSchema, wsServerMessageSchema } from '@puddle/shared';
import type { ConnectionAuthority } from '../auth/connection-authority.js';
import type { BrowserAuthority, BrowserRecord } from './browser-authority.js';
import { openAccess } from './access.js';
import type { ProxyTarget } from './proxy.js';
import { forwardWsMessage } from './ws-flow.js';

/** Authenticates both legs; browser writes wait for an explicit upstream acknowledgement. */
export class WsBridge {
  private readonly server = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  constructor(
    private readonly browsers: BrowserAuthority,
    private readonly authority: ConnectionAuthority,
    private readonly target: ProxyTarget,
    private readonly ssh: boolean,
    private readonly bandwidth?: SshBandwidth,
  ) {}
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    this.server.handleUpgrade(req, socket, head, (browser) => {
      let upstream: WebSocket | null = null;
      let resource: ReturnType<typeof openAccess> | null = null;
      let ready = false;
      const redraw = new RedrawDecoder();
      let authorisation: BrowserRecord | null = null;
      const timer = setTimeout(
        () =>
          browser.close(
            authorisation ? 4410 : 4401,
            authorisation ? 'upstream_unavailable' : 'browser_rejected',
          ),
        5000,
      );
      const close = () => {
        ready = false;
        upstream?.terminate();
        browser.close(4410, 'upstream_unavailable');
      };
      browser.on('error', close);
      browser.on('close', () => {
        clearTimeout(timer);
        resource?.release();
        upstream?.terminate();
      });
      browser.on('message', (raw) => {
        const parsed = (() => {
          try {
            return wsClientMessageSchema.safeParse(JSON.parse(String(raw)));
          } catch {
            return null;
          }
        })();
        if (!parsed?.success) {
          browser.close(4400, 'malformed message');
          return;
        }
        const message = parsed.data;
        // Only the bridge negotiates the upstream encoding. It is invisible
        // to the browser and an older daemon simply ignores the opt-in.
        if (
          ready &&
          resource?.valid() &&
          ['stdin', 'attach', 'history', 'resize'].includes(message.t)
        )
          this.bandwidth?.interactive();
        if (message.t === 'received') return; // acknowledgements belong to this bridge
        if (message.t === 'attach') {
          message.pace = this.ssh ? true : undefined;
          if (this.ssh) message.redraw = true;
          else delete message.redraw;
        }
        if (message.t === 'auth') {
          if (resource) {
            browser.close(4401, 'browser_rejected');
            return;
          }
          const record = this.browsers.authenticate(message.token);
          if (!record) {
            browser.close(4401, 'browser_rejected');
            return;
          }
          authorisation = record;
          if (this.authority.state !== 'ready') {
            browser.close(4410, this.authority.state);
            return;
          }
          try {
            resource = openAccess(
              { authority: this.authority, browsers: this.browsers, browser: record },
              close,
            );
          } catch {
            close();
            return;
          }
          const captured = resource;
          upstream = new WebSocket(`ws://${this.target.host}:${this.target.port}/ws`);
          upstream.on('error', close);
          upstream.on('close', close);
          upstream.on('open', () => {
            if (!captured.valid()) {
              close();
              return;
            }
            upstream?.send(
              JSON.stringify({ t: 'auth', token: captured.token, resource: captured.id }),
            );
          });
          upstream.on('message', (data) => {
            if (!captured.valid()) {
              close();
              return;
            }
            let output: typeof data | string = data;
            if (!ready || this.ssh) {
              try {
                const message = JSON.parse(String(data)) as { t?: string };
                if (!ready) {
                  if (message.t !== 'authenticated') return close();
                  clearTimeout(timer);
                  ready = true;
                } else if (message.t === 'redraw' || message.t === 'output') {
                  const parsed = wsServerMessageSchema.parse(message);
                  if (parsed.t !== 'redraw' && parsed.t !== 'output') return close();
                  if (parsed.frame) {
                    upstream!.send(JSON.stringify({ t: 'received', frame: parsed.frame }));
                    delete parsed.frame;
                  }
                  output = JSON.stringify(redraw.decode(parsed));
                }
              } catch {
                close();
                return;
              }
            }
            forwardWsMessage(upstream!, browser, output, () => captured.valid(), close);
          });
        } else {
          if (!ready || !resource?.valid() || upstream?.readyState !== WebSocket.OPEN) {
            close();
            return;
          }
          if (authorisation) this.browsers.touch(authorisation);
          const captured = resource;
          forwardWsMessage(
            browser,
            upstream,
            JSON.stringify(message),
            () => captured.valid(),
            close,
          );
        }
      });
    });
  }
  close(): void {
    for (const client of this.server.clients) client.terminate();
    this.server.close();
  }
}
