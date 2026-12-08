import { connect } from 'node:net';
import type { Duplex } from 'node:stream';
import { checkIpcProof, ipcChallenge, ipcPath, jsonLines } from '@puddle/shared/node';

/**
 * What holds a Windows home's host control pipe (stage 4 plan, S4-9):
 * - `proven`: the home's daemon, which answered with the home's proof.
 * - `foreign`: something answered without that proof (or with a line that is
 *   not JSON). It cannot read the home, so it is not the home's daemon. A
 *   reply carrying the right proof is `proven` even when its other fields
 *   are not this build's.
 * - `silent`: something holds the name and does not answer within the bound.
 *   A hung daemon and a squatter cannot be told apart.
 * - `absent`: no pipe of that name.
 *
 * Only `foreign` is evidence for renaming the home's pipes (rotateIpcNonce):
 * silence never is.
 */
export type HostPipeState = 'proven' | 'foreign' | 'silent' | 'absent';

export interface HostPipeProbeOptions {
  timeoutMs?: number;
  /** Test seam: how the pipe is opened. */
  connect?: (path: string) => Duplex;
}

export function probeHostPipe(
  home: string,
  options: HostPipeProbeOptions = {},
): Promise<HostPipeState> {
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
    const settle = (state: HostPipeState) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      stop();
      socket.destroy();
      resolve(state);
    };
    // An absolute deadline: an idle timeout would restart on every byte a squatter trickles in.
    const deadline = setTimeout(() => settle('silent'), options.timeoutMs ?? 5000);
    const stop = jsonLines(
      socket,
      (value) => {
        // The proof is read from the raw object, whatever the reply's schema
        // says: a daemon of this home from another build may add or change
        // reply fields, and only a missing or wrong proof makes a holder
        // foreign. A proven reply is the home's daemon, never grounds to rotate.
        const proof =
          typeof value === 'object' &&
          value !== null &&
          typeof (value as { proof?: unknown }).proof === 'string'
            ? (value as { proof: string }).proof
            : undefined;
        settle(checkIpcProof(home, 'host', challenge, proof) ? 'proven' : 'foreign');
      },
      () => settle('foreign'),
    );
    socket.once('error', (error: NodeJS.ErrnoException) =>
      settle(error.code === 'ENOENT' ? 'absent' : 'silent'),
    );
    socket.once('close', () => settle('silent'));
    socket.write(JSON.stringify({ t: 'open', challenge }) + '\n');
  });
}
