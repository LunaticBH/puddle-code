import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { BulkForward } from '../../src/lib/transport/bulk-forward.js';
import { buildApp } from '../../../daemon/src/http/app.js';
import { LeaseRegistry } from '../../../daemon/src/security/leases.js';

it('matches anonymous rejected probes only for the same daemon instance', async () => {
  const authority = new LeaseRegistry();
  try {
    const app = buildApp({ version: 'test', authority });
    const probe = async (instance: typeof app) => {
      const result = await instance.request('http://localhost/api/version', {
        method: 'HEAD',
        headers: { host: 'localhost', 'x-puddle-forward-probe': '1' },
      });
      expect(result.status).toBe(401);
      return result.headers.get('x-puddle-instance');
    };
    const marker = await probe(app);
    expect(marker).toBeTruthy();
    expect(await probe(app)).toBe(marker);
    expect(await probe(buildApp({ version: 'test', authority }))).not.toBe(marker);
  } finally {
    authority.dispose();
  }
});

it.skipIf(process.platform === 'win32')(
  'warms a separate private forward, drops it on generation change and never blocks the primary',
  async () => {
    const marker = randomUUID();
    const server = createServer((req, res) => {
      if (req.method === 'HEAD') res.writeHead(401, { 'x-puddle-instance': marker });
      res.end('ok');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as { port: number }).port;
    const primary = { host: '127.0.0.1', port };
    const forward = new BulkForward(
      'fake',
      fileURLToPath(new URL('../helpers/fake-ssh.mjs', import.meta.url)),
    );
    try {
      expect(forward.target(primary, port, 'g1')).toBe(primary);
      await vi.waitFor(() => expect(forward.target(primary, port, 'g1').socketPath).toBeTruthy(), {
        timeout: 5000,
      });
      const target = forward.target(primary, port, 'g1');
      const result = await new Promise<number | undefined>((resolve, reject) => {
        const req = request({ ...target, agent: false }, (res) => {
          res.resume();
          resolve(res.statusCode);
        });
        req.on('error', reject);
        req.end();
      });
      expect(result).toBe(200);
      expect(forward.target(primary, port, 'g2')).toBe(primary);
    } finally {
      forward.close();
      server.closeAllConnections();
      server.close();
    }
  },
);
