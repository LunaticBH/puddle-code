import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { inspectHostLocally } from '../../src/lib/auth/host-inspection.js';

// No modern daemon serves the host endpoint in these homes. On POSIX the
// socket file is absent before connecting; on Windows the missing named pipe
// only shows up as ENOENT from connect. Both must reach the legacy host.

const homes: string[] = [];
let server: Server | undefined;
afterEach(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  }
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});
function temporaryHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'puddle-inspect-'));
  homes.push(home);
  return home;
}

it('reports no host when the host endpoint and the legacy host are both absent', async () => {
  await expect(inspectHostLocally(temporaryHome())).resolves.toBeNull();
});

it('falls back to the legacy host when the host endpoint is absent', async () => {
  const home = temporaryHome();
  const token = 'd'.repeat(64);
  writeFileSync(join(home, 'token'), token + '\n', { mode: 0o600 });
  server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.statusCode = 401;
      res.end('{}');
      return;
    }
    res.end(
      JSON.stringify(
        req.url === '/api/version'
          ? { version: '0.1.13', protocol: { major: 17, minor: 3 } }
          : [{ status: 'running' }, { status: 'exited' }],
      ),
    );
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  writeFileSync(join(home, 'runtime.json'), JSON.stringify({ port }));
  await expect(inspectHostLocally(home)).resolves.toEqual({
    t: 'inspection',
    port,
    version: { version: '0.1.13', protocol: { major: 17, minor: 3 } },
    liveSessions: 1,
  });
});
