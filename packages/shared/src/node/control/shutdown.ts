import { connect } from 'node:net';
import type { Duplex } from 'node:stream';
import {
  HOST_SHUTDOWN_INTRODUCED,
  controlResponseSchema,
} from '../../api/connection/connection-auth.js';
import { supportsForkFeature, type PeerProtocol } from '../../fork/protocol.js';
import { checkIpcProof, ipcChallenge, ipcPath, jsonLines } from '../security.js';

/**
 * What a `shutdown` request found (fork 72).
 * - `stopping`: the home's daemon proved itself and is stopping. It exits 0
 *   once stopped; on Windows its pipe is the last thing it closes.
 * - `unavailable`: the home's daemon proved itself but is not ready (still
 *   starting, or already stopping).
 * - `refused`: the home's daemon proved itself and does not accept the request.
 * - `foreign`: something answered without the home's proof. It is not the
 *   home's daemon, and nothing more was sent to it.
 * - `silent`: no answer within the bound, or the connection closed first. A
 *   hung daemon and a squatter cannot be told apart.
 * - `absent`: no pipe of that name.
 * - `unsupported`: nothing was sent, since only a Windows daemon at fork 72 or
 *   later accepts the request.
 */
export type HostShutdownResult =
  'stopping' | 'unavailable' | 'refused' | 'foreign' | 'silent' | 'absent' | 'unsupported';

export interface HostShutdownOptions {
  /** The daemon's protocol as two counters, from an earlier inspection or this build's own. */
  peer: PeerProtocol | null | undefined;
  /** Injected for tests; this machine's platform by default. */
  platform?: NodeJS.Platform;
  /** An absolute bound on the answer. */
  timeoutMs?: number;
  /** Test seam: how the pipe is opened. */
  connect?: (path: string) => Duplex;
}

/**
 * Ask the daemon serving `home` to stop gracefully over its private host
 * control channel. Windows has no service manager or signal to stop another
 * process gracefully, so only a Windows daemon at fork 72 or later accepts the
 * request: anything else gives `unsupported` without connecting. The request
 * carries a fresh challenge, and an answer is believed only with the home's
 * proof. One request is sent at most; an uncertain result is never retried here.
 */
export function requestHostShutdown(
  home: string,
  options: HostShutdownOptions,
): Promise<HostShutdownResult> {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32' || !supportsForkFeature(options.peer, HOST_SHUTDOWN_INTRODUCED))
    return Promise.resolve('unsupported');
  const challenge = ipcChallenge();
  const path = ipcPath(home, 'host');
  return new Promise((resolve) => {
    let settled = false;
    let socket: Duplex;
    try {
      socket = (options.connect ?? connect)(path);
    } catch {
      resolve('silent');
      return;
    }
    const settle = (result: HostShutdownResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      stop();
      socket.destroy();
      resolve(result);
    };
    // An absolute deadline: an idle timeout would restart on every byte a squatter trickles in.
    const deadline = setTimeout(() => settle('silent'), options.timeoutMs ?? 5000);
    const stop = jsonLines(
      socket,
      (value) => {
        const reply = controlResponseSchema.safeParse(value);
        const proof =
          reply.success && 'proof' in reply.data
            ? (reply.data.proof as string | undefined)
            : undefined;
        if (!reply.success || !checkIpcProof(home, 'host', challenge, proof))
          return settle('foreign');
        if (reply.data.t === 'shutting_down') return settle('stopping');
        if (reply.data.t === 'error' && reply.data.code === 'unavailable')
          return settle('unavailable');
        if (reply.data.t === 'error') return settle('refused');
        settle('foreign');
      },
      () => settle('foreign'),
      4096,
    );
    socket.once('error', (error: NodeJS.ErrnoException) =>
      settle(error.code === 'ENOENT' ? 'absent' : 'silent'),
    );
    socket.once('close', () => settle('silent'));
    socket.write(JSON.stringify({ t: 'shutdown', challenge }) + '\n');
  });
}
