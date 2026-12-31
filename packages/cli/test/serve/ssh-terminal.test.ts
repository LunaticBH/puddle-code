import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { secret } from '@puddle/shared/node';
import type { WsServerMessage } from '@puddle/shared';
import { expect, it, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { LeaseRegistry } from '../../../daemon/src/security/leases.js';
import { WsGateway, type WsGatewayDeps } from '../../../daemon/src/ws/gateway.js';
import { terminalCompression } from '../../../daemon/src/ws/compression.js';
import { WsBridge } from '../../src/lib/serve/ws-bridge.js';
import type { ConnectionAuthority } from '../../src/lib/auth/connection-authority.js';
import type { BrowserAuthority } from '../../src/lib/serve/browser-authority.js';

it('terminates redraw compression at the SSH bridge and keeps stdin live during paged replay', async () => {
  const host = '127.0.0.1';
  const authority = new LeaseRegistry();
  const { token } = authority.create();
  const target = { session: 'fixture', term: 'agent' };
  const data = Array.from({ length: 1000 }, (_, i) => `fixture line ${i}\r\n`).join('');
  let output!: (message: WsServerMessage) => void;
  const input = vi.fn(async () => {});
  const gateway = new WsGateway({
    authority,
    ptys: new EventEmitter(),
    service: Object.assign(new EventEmitter(), { get: vi.fn() }),
    runtimeTerminals: {
      hasSession: () => true,
      open: (_session: string, _term: string, viewer: { send(message: WsServerMessage): void }) => {
        output = viewer.send;
        return {
          start: async () => output({ t: 'replay', ...target, data }),
          input,
          dispose: vi.fn(),
        };
      },
    },
  } as unknown as WsGatewayDeps);
  const wire: WsServerMessage[] = [];
  const server = new WebSocketServer({ host, port: 0, perMessageDeflate: terminalCompression });
  server.on('connection', (peer) => {
    const connection = gateway.connection();
    const context = {
      get readyState() {
        return peer.readyState;
      },
      send(text: string) {
        wire.push(JSON.parse(text));
        peer.send(text);
      },
      close: () => peer.close(),
    } as Parameters<typeof connection.onMessage>[1];
    peer.on('message', (data) => connection.onMessage({ data }, context));
    peer.on('close', () => connection.onClose({}, context));
  });
  await once(server, 'listening');
  const browsers = {
    authenticate: () => ({}),
    bind: () => () => {},
    valid: () => true,
    touch: () => {},
  };
  const connection = {
    state: 'ready',
    credential: () => token,
    resource: () => ({ id: secret(), valid: () => true, release: () => {} }),
  };
  const bridge = new WsBridge(
    browsers as unknown as BrowserAuthority,
    connection as unknown as ConnectionAuthority,
    { host, port: (server.address() as AddressInfo).port },
    true,
  );
  const frontend = createServer();
  frontend.on('upgrade', (req, socket, head) => bridge.upgrade(req, socket, head));
  frontend.listen(0, host);
  await once(frontend, 'listening');
  const client = new WebSocket(`ws://${host}:${(frontend.address() as AddressInfo).port}/ws`);
  const received: WsServerMessage[] = [];
  client.on('message', (bytes) => received.push(JSON.parse(String(bytes))));
  try {
    await once(client, 'open');
    client.send(JSON.stringify({ t: 'auth', token: 'browser' }));
    await vi.waitFor(() => expect(received[0]?.t).toBe('authenticated'));
    client.send(JSON.stringify({ t: 'attach', ...target, cols: 80, rows: 24, paged: true }));
    await vi.waitFor(() => expect(received[1]?.t).toBe('replay'));
    const replay = received[1]!;
    if (replay.t !== 'replay' || !replay.before) throw new Error('Expected a paged replay');
    expect(replay.data.length).toBeLessThan(data.length / 5);
    client.send(JSON.stringify({ t: 'stdin', ...target, data: 'x' }));
    await vi.waitFor(() => expect(input).toHaveBeenCalledWith('x'));
    const frame = data.slice(0, 3000);
    for (const part of [frame, frame + '✓']) output({ t: 'output', ...target, data: part });
    client.send(JSON.stringify({ t: 'history', ...target, before: replay.before }));
    await vi.waitFor(() => expect(received[4]?.t).toBe('history'));
    expect(wire[3]).toMatchObject({ t: 'redraw', delta: true });
    expect(received.slice(2, 4)).toEqual(
      [frame, frame + '✓'].map((data) => ({ t: 'output', ...target, data })),
    );
  } finally {
    client.terminate();
    bridge.close();
    frontend.close();
    authority.dispose();
    for (const peer of server.clients) peer.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
