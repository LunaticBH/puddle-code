import { rmSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import {
  atomicPrivateJson,
  checkIpcProof,
  digest,
  ipcChallenge,
  ipcPath,
  ipcProof,
  jsonLines,
  listenPrivate,
  checkIpcEndpoint,
  readPrivateJson,
  secret,
} from '@puddle/shared/node';
import {
  launcherProofScope,
  launcherProvenSchema,
  launcherRequestSchema,
  launcherResponseSchema,
  launcherShutdownResponseSchema,
} from '@puddle/shared';

// Windows named pipes use an additional owner-stored secret, never the registry.
function secretFile(home: string, path: string) {
  return join(home, 'launcher-authority', digest(path) + '.json');
}

export interface LauncherOptions {
  /** Injected for tests; this machine's platform by default. */
  platform?: NodeJS.Platform;
  /**
   * Accepts the launcher `shutdown` request on Windows, where no signal can
   * stop another process gracefully: called once `stopping` is sent. Without
   * it, and on every other platform, the request closes the connection.
   */
  onShutdown?: () => void;
}

/**
 * The frontend's private launcher pipe. On Windows a client first sends a
 * `challenge` and gets `proven` with `ipcProof(home, launcherProofScope(path),
 * challenge)`: any local user could serve a pipe name it saw, and the client
 * releases its stored secret only to a server that can read the home.
 */
export async function startLauncher(
  home: string,
  identity: string,
  invite: () => string,
  options: LauncherOptions = {},
) {
  const platform = options.platform ?? process.platform;
  const onShutdown = platform === 'win32' ? options.onShutdown : undefined;
  const path = ipcPath(home, `launcher:${identity}`);
  const pipeSecret = platform === 'win32' ? secret() : undefined;
  const sockets = new Set<Socket>();
  const server = await listenPrivate(path, (socket) => {
    sockets.add(socket);
    socket.setTimeout(5000, () => socket.destroy());
    let used = false;
    let challenged = false;
    jsonLines(
      socket,
      (value) => {
        const request = launcherRequestSchema.parse(value);
        if (request.t === 'challenge') {
          if (used || challenged || platform !== 'win32') return socket.destroy();
          challenged = true;
          socket.write(
            JSON.stringify({
              t: 'proven',
              proof: ipcProof(home, launcherProofScope(path), request.challenge),
            }) + '\n',
          );
          return;
        }
        if (used || (pipeSecret && digest(request.secret ?? '') !== digest(pipeSecret)))
          return socket.destroy();
        used = true;
        if (request.t === 'shutdown') {
          if (!onShutdown) return socket.destroy();
          socket.end(JSON.stringify({ t: 'stopping' }) + '\n');
          onShutdown();
          return;
        }
        socket.end(JSON.stringify({ url: invite() }) + '\n');
      },
      () => socket.destroy(),
    );
    socket.on('error', () => socket.destroy());
    socket.on('close', () => sockets.delete(socket));
  });
  // Frontends with the same identity share the pipe and its secret file. The
  // secret is written only once this instance holds the pipe, so a launcher
  // that failed to bind never overwrites the live one's secret; a client that
  // connects before the write fails safely on the missing file.
  if (pipeSecret) {
    try {
      atomicPrivateJson(secretFile(home, path), { secret: pipeSecret });
    } catch (err) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      throw err;
    }
  }
  return {
    path,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      // Removed while the pipe is still held, so no successor can have written
      // its own secret yet, and only if the file still holds this instance's.
      if (pipeSecret) removeOwnSecret(secretFile(home, path), pipeSecret);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function removeOwnSecret(file: string, pipeSecret: string): void {
  let stored: unknown;
  try {
    stored = readPrivateJson(file);
  } catch {
    return;
  }
  const value = (stored as { secret?: unknown } | null)?.secret;
  if (typeof value === 'string' && digest(value) === digest(pipeSecret))
    rmSync(file, { force: true });
}

export interface LauncherClientOptions {
  /** Injected for tests; this machine's platform by default. */
  platform?: NodeJS.Platform;
  /** Test seam: how the launcher pipe is opened. */
  connect?: (path: string) => Socket;
}

export async function requestInvitation(
  home: string,
  path: string,
  options: LauncherClientOptions = {},
): Promise<string> {
  return (await launcherRequest(home, path, 'invite', launcherResponseSchema.parse, options)).url;
}

/**
 * Ask a Windows frontend to stop over its launcher pipe; resolves once it has
 * acknowledged. Windows has no signal another process can send it.
 */
export async function requestFrontendShutdown(
  home: string,
  path: string,
  options: LauncherClientOptions = {},
): Promise<void> {
  await launcherRequest(home, path, 'shutdown', launcherShutdownResponseSchema.parse, options);
}

async function launcherRequest<T>(
  home: string,
  path: string,
  t: 'invite' | 'shutdown',
  parse: (value: unknown) => T,
  options: LauncherClientOptions,
): Promise<T> {
  const platform = options.platform ?? process.platform;
  let pipeSecret: string | undefined;
  if (platform === 'win32') {
    const stored = readPrivateJson(secretFile(home, path)) as { secret: string };
    pipeSecret = stored.secret;
  } else checkIpcEndpoint(path);
  const challenge = platform === 'win32' ? ipcChallenge() : undefined;
  return new Promise((resolve, reject) => {
    const socket = (options.connect ?? connect)(path);
    let proven = challenge === undefined;
    const send = () =>
      socket.write(JSON.stringify({ t, ...(pipeSecret ? { secret: pipeSecret } : {}) }) + '\n');
    socket.setTimeout(5000, () => socket.destroy(new Error('Launcher did not answer')));
    jsonLines(
      socket,
      (value) => {
        if (!proven) {
          const answer = launcherProvenSchema.safeParse(value);
          if (
            !answer.success ||
            !checkIpcProof(home, launcherProofScope(path), challenge!, answer.data.proof)
          ) {
            // The stored secret is never sent to a server that cannot read the home.
            socket.destroy(new Error("The launcher pipe is not served by this home's frontend"));
            return;
          }
          proven = true;
          send();
          return;
        }
        const message = parse(value);
        resolve(message);
        socket.end();
      },
      () => socket.destroy(new Error('Invalid launcher reply')),
    );
    socket.on('error', reject);
    socket.on('close', () =>
      reject(
        new Error(`Launcher closed without ${t === 'invite' ? 'an invitation' : 'an answer'}`),
      ),
    );
    if (challenge !== undefined) socket.write(JSON.stringify({ t: 'challenge', challenge }) + '\n');
    else send();
  });
}
