import { connect } from 'node:net';
import type { Duplex, Readable, Writable } from 'node:stream';
import {
  controlRequestSchema,
  controlResponseSchema,
  serializeHostUpdateCommand,
  type ControlRequest,
} from '@puddle/shared';
import {
  checkIpcEndpoint,
  checkIpcProof,
  ipcChallenge,
  ipcPath,
  jsonLines,
} from '@puddle/shared/node';

export interface HostControlRelayOptions {
  /** Injected for tests; this machine's platform by default. */
  platform?: NodeJS.Platform;
  /** Test seam: how the home's host pipe is opened. By default its endpoint is checked first. */
  connect?: (path: string) => Duplex;
}

/**
 * The SSH host-control helper's relay: the client's frames on `input` go to
 * the home's host pipe and its answers to `output`, one JSON line each.
 *
 * On Windows (fork 72) the helper is the process that connects to the pipe,
 * which any local user could be serving, and the only one that can check the
 * server against the home: it adds a challenge to the client's first `open`
 * (keeping one the client sent) and forwards nothing in either direction
 * until the first answer carries the home's proof. A client frame before that
 * answer, an answer without the proof, or a first frame other than `open`
 * ends the relay with `{t: 'error', code: 'unavailable'}` and nothing more is
 * written to the pipe. POSIX frames pass through unchanged.
 */
export function relayHostControl(
  home: string,
  input: Readable,
  output: Writable,
  options: HostControlRelayOptions = {},
): void {
  const platform = options.platform ?? process.platform;
  const path = ipcPath(home, 'host');
  const open =
    options.connect ??
    ((at: string) => {
      checkIpcEndpoint(at, platform);
      return connect(at);
    });
  const socket = open(path);
  let challenge: string | undefined;
  // POSIX trusts the socket's private directory instead.
  let proven = platform !== 'win32';
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    socket.destroy();
    input.destroy();
  };
  const refuse = () => {
    if (stopped) return;
    output.write(JSON.stringify({ t: 'error', code: 'unavailable' }) + '\n');
    stop();
  };
  jsonLines(
    input,
    (value) => {
      if (stopped) return;
      let message: ControlRequest = controlRequestSchema.parse(value);
      if (!proven) {
        // One `open`, then silence until the server has proved itself.
        if (challenge !== undefined || message.t !== 'open') return refuse();
        challenge = message.challenge ?? ipcChallenge();
        message = { ...message, challenge };
      }
      // Parsing normalises legacy field names. Restore the published wire shape
      // before forwarding to older daemons that still require those names.
      const forwarded =
        message.t === 'host-update'
          ? { ...message, command: serializeHostUpdateCommand(message.command) }
          : message;
      if (!socket.write(JSON.stringify(forwarded) + '\n')) input.pause();
    },
    stop,
  );
  jsonLines(
    socket,
    (value) => {
      if (stopped) return;
      const message = controlResponseSchema.parse(value);
      if (!proven) {
        const proof = 'proof' in message ? message.proof : undefined;
        if (challenge === undefined || !checkIpcProof(home, 'host', challenge, proof))
          return refuse();
        proven = true;
      }
      if (!output.write(JSON.stringify(message) + '\n')) socket.pause();
    },
    stop,
  );
  socket.on('drain', () => input.resume());
  output.on('drain', () => socket.resume());
  input.on('end', stop);
  input.on('error', stop);
  output.on('error', stop);
  socket.on('error', stop);
  socket.on('close', stop);
}
