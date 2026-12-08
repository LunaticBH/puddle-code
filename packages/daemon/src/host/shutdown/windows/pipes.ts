import { connect, type Socket } from 'node:net';
import { checkIpcProof, ipcChallenge, ipcPath, jsonLines } from '@puddle/shared/node';

/**
 * What holds a Windows home's host pipe: `proven` is the home's daemon, which answered
 * with the home's proof. `foreign` answered without it, `silent` holds the name without
 * answering in time, `absent` has no pipe of that name. The same reading as the CLI's
 * installer probe (cli/src/lib/installation/windows/pipes.ts); only `proven` lets Shut
 * down review a running daemon.
 */
export type HostPipeState = 'proven' | 'foreign' | 'silent' | 'absent';

const PROBE_MS = 3000;

export function probeHostPipe(
  home: string,
  open: (path: string) => Socket = connect,
): Promise<HostPipeState> {
  const challenge = ipcChallenge();
  return new Promise((resolve) => {
    let settled = false;
    let socket: Socket;
    try {
      socket = open(ipcPath(home, 'host'));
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
    // An absolute deadline: an idle timeout would restart on every byte a squatter sends.
    const deadline = setTimeout(() => settle('silent'), PROBE_MS);
    const stop = jsonLines(
      socket,
      (value) => {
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

/**
 * Whether anything serves one of the home's pipes. Only ENOENT is absence: a probe that
 * does not settle in time counts as served, so a timeout is never read as a stop.
 */
export function pipeServed(
  home: string,
  scope: 'host' | 'remote',
  open: (path: string) => Socket = connect,
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = open(ipcPath(home, scope));
    let settled = false;
    const settle = (served: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(served);
    };
    const timer = setTimeout(() => settle(true), PROBE_MS);
    socket.once('connect', () => settle(true));
    socket.once('error', (error: NodeJS.ErrnoException) => settle(error.code !== 'ENOENT'));
  });
}
