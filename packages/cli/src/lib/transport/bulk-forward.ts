import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProxyTarget } from '../serve/proxy.js';
import { sleep } from './net.js';

// No credential is sent until both OpenSSH connections reach the same running
// daemon. This ephemeral equality check also handles aliases backed by a pool.
function probe(target: ProxyTarget): Promise<string | undefined> {
  return new Promise((resolve) => {
    const req = request(
      {
        ...target,
        agent: false,
        method: 'HEAD',
        path: '/api/version',
        headers: { host: '127.0.0.1', 'x-puddle-forward-probe': '1' },
        signal: AbortSignal.timeout(4000),
      },
      (res) => {
        const marker = res.headers['x-puddle-instance'];
        res.resume();
        resolve(
          res.statusCode === 401 && typeof marker === 'string' && /^[0-9a-f-]{36}$/.test(marker)
            ? marker
            : undefined,
        );
      },
    );
    req.on('error', () => resolve(undefined));
    req.end();
  });
}

interface Attempt {
  child: ChildProcess;
  dir: string;
  generation: string;
  remotePort: number;
  ready?: ProxyTarget;
}

/** Optional independent TCP connection. A private Unix listener avoids racing
 * for a second public loopback port. Losing it never retries a request. */
export class BulkForward {
  private current?: Attempt;
  private retryAt = 0;
  private stopped = false;
  constructor(
    private readonly host: string,
    private readonly binary = 'ssh',
  ) {}

  target(primary: ProxyTarget, remotePort: number, generation: string | null): ProxyTarget {
    if (this.stopped || !generation) return primary;
    if (
      this.current &&
      (this.current.generation !== generation || this.current.remotePort !== remotePort)
    )
      this.reset();
    if (!this.current && Date.now() >= this.retryAt) {
      this.retryAt = Date.now() + 120000;
      this.start({ ...primary }, remotePort, generation);
    }
    return this.current?.ready ?? primary;
  }

  private start(primary: ProxyTarget, remotePort: number, generation: string) {
    let dir: string | undefined;
    try {
      dir = mkdtempSync(join(tmpdir(), 'puddle-bulk-'));
      const socketPath = join(dir, 'forward');
      if (Buffer.byteLength(socketPath) > 100 || socketPath.includes(':'))
        throw new Error('Unsupported socket path');
      const child = spawn(
        this.binary,
        [
          '-T',
          '-S',
          'none',
          '-o',
          'ControlMaster=no',
          '-o',
          'BatchMode=yes',
          '-o',
          'StrictHostKeyChecking=yes',
          '-o',
          'UpdateHostKeys=no',
          '-o',
          'ForwardAgent=no',
          '-o',
          'PermitLocalCommand=no',
          '-o',
          'ExitOnForwardFailure=yes',
          '-o',
          'ConnectTimeout=12',
          '-o',
          'ServerAliveInterval=15',
          '-o',
          'ServerAliveCountMax=3',
          '-o',
          'ForkAfterAuthentication=no',
          '-L',
          socketPath + ':127.0.0.1:' + remotePort,
          this.host,
          'cat',
        ],
        // connect.ts never starts a bulk forward on Windows. Hidden all the same, by the rule.
        { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true },
      );
      // The remote cat sees EOF even when the frontend dies without cleanup.
      const attempt: Attempt = { child, dir, generation, remotePort };
      this.current = attempt;
      const failed = () => {
        if (this.current === attempt) this.reset();
      };
      child.stdin.on('error', failed);
      child.once('error', failed);
      child.once('exit', failed);
      void this.verify(attempt, primary, socketPath).catch(failed);
    } catch {
      if (dir) {
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          /* optional cleanup */
        }
      }
    }
  }

  private async verify(attempt: Attempt, primary: ProxyTarget, socketPath: string) {
    const until = Date.now() + 18000;
    while (this.current === attempt && !existsSync(socketPath) && Date.now() < until)
      await sleep(120);
    if (this.current !== attempt) return;
    const candidate = { ...primary, socketPath };
    const [expected, actual] = await Promise.all([probe(primary), probe(candidate)]);
    if (this.current !== attempt) return;
    if (!expected || expected !== actual) return this.reset();
    attempt.ready = candidate;
  }

  reset() {
    const attempt = this.current;
    this.current = undefined;
    if (!attempt) return;
    attempt.child.stdin?.end();
    attempt.child.kill('SIGTERM');
    try {
      rmSync(attempt.dir, { recursive: true, force: true });
    } catch {
      /* private stale socket */
    }
  }

  close() {
    this.stopped = true;
    this.reset();
  }
}
