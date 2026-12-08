import type { Server, Socket } from 'node:net';
import { ipcPath, ipcProof, listenPrivate } from '../../src/node/security.js';

/**
 * How a test server on a runtime pipe answers a challenge:
 * - `prove`: as a runtime owner of the home does (runtime protocol 1.3);
 * - `wrong-proof`: a squatter that guesses;
 * - `error`: a 1.2 owner or a squatter that refuses the request;
 * - `garbage`: a frame that is no runtime message;
 * - `silent`: accepts and never answers;
 * - `close`: closes at once, as an owner at its connection limit does;
 * - `trickle`: announces a long frame and then sends one byte at a time,
 *   each well inside an idle timeout, so the frame never completes.
 */
export type RuntimePipeBehaviour =
  'prove' | 'wrong-proof' | 'error' | 'garbage' | 'silent' | 'close' | 'trickle';

function frame(value: unknown): Buffer {
  const json = Buffer.from(JSON.stringify(value), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32BE(json.length, 0);
  return Buffer.concat([header, json]);
}

/** A server on `runtime:<id>` of the home speaking the runtime framing; it records every byte it receives. */
export async function runtimePipeServer(
  home: string,
  runtimeId: string,
  behaviour: RuntimePipeBehaviour,
  /** Whose ipc-key `prove` answers with: another home's plays a server that cannot read this one. */
  proofHome = home,
): Promise<{ received: () => Buffer; close: () => Promise<void> }> {
  const scope = `runtime:${runtimeId}`;
  const chunks: Buffer[] = [];
  const sockets = new Set<Socket>();
  const timers = new Set<NodeJS.Timeout>();
  const server: Server = await listenPrivate(ipcPath(home, scope), (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    if (behaviour === 'close') {
      socket.destroy();
      return;
    }
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length < 4 || buffer.length < 4 + buffer.readUInt32BE(0)) return;
      const request = JSON.parse(buffer.subarray(4, 4 + buffer.readUInt32BE(0)).toString()) as {
        id: string;
        challenge: string;
      };
      buffer = buffer.subarray(4 + buffer.readUInt32BE(0));
      if (behaviour === 'prove')
        socket.write(
          frame({
            t: 'proven',
            id: request.id,
            proof: ipcProof(proofHome, scope, request.challenge),
          }),
        );
      else if (behaviour === 'wrong-proof')
        socket.write(frame({ t: 'proven', id: request.id, proof: 'ab'.repeat(32) }));
      else if (behaviour === 'error')
        socket.write(
          frame({ t: 'error', id: request.id, code: 'invalid_request', message: 'unknown' }),
        );
      else if (behaviour === 'garbage') socket.write(frame({ hello: 'world' }));
      else if (behaviour === 'trickle') {
        const header = Buffer.alloc(4);
        header.writeUInt32BE(4000, 0);
        socket.write(header);
        const timer = setInterval(() => {
          if (!socket.destroyed) socket.write(Buffer.from(' '));
        }, 50);
        timers.add(timer);
        socket.on('close', () => {
          clearInterval(timer);
          timers.delete(timer);
        });
      }
    });
  });
  return {
    received: () => Buffer.concat(chunks),
    close: async () => {
      for (const timer of timers) clearInterval(timer);
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
