import { timingSafeEqual } from 'node:crypto';
import type { RuntimeLaunch, RuntimeRequest, RuntimeResponse } from '@puddle/shared';
import { ipcProof } from '@puddle/shared/node';

type LaunchRequest = Extract<RuntimeRequest, { t: 'challenge' | 'shutdown' }>;

/**
 * What an owner accepts before, and apart from, controller authority
 * (runtime protocol 1.3): a pipe challenge and the launch-secret `shutdown`.
 */
export class RuntimeLaunchAuthority {
  private shutdownRequested = false;
  /**
   * The owner's pipe listens before start-up has finished. A shutdown that
   * arrives meanwhile is answered at once but acted on only once start-up
   * has succeeded; after a failed start the owner has already stopped.
   */
  private startup: 'starting' | 'running' | 'failed' = 'starting';

  constructor(
    private readonly home: string,
    private readonly launch: Pick<RuntimeLaunch, 'identity' | 'secret'>,
    private readonly platform: NodeJS.Platform,
    private readonly onShutdown: () => void,
  ) {}

  /** Start-up has finished: run a shutdown that arrived during it, if any. */
  started(ok: boolean): void {
    if (this.startup !== 'starting') return;
    this.startup = ok ? 'running' : 'failed';
    if (ok && this.shutdownRequested) this.onShutdown();
  }

  /** The launch secret and identity, compared without leaking the secret through timing. */
  authorises(request: { secret: string; runtime_id: string; incarnation: string }): boolean {
    const sameSecret = timingSafeEqual(
      Buffer.from(request.secret, 'hex'),
      Buffer.from(this.launch.secret, 'hex'),
    );
    return (
      sameSecret &&
      request.runtime_id === this.launch.identity.runtime_id &&
      request.incarnation === this.launch.identity.incarnation
    );
  }

  /**
   * Answer `challenge` or `shutdown`. `first` says whether the request was the
   * connection's first frame. A shutdown's effect runs once, after its reply
   * and after start-up has succeeded.
   */
  answer(request: LaunchRequest, first: boolean, reply: (response: RuntimeResponse) => void): void {
    const fail = (code: 'invalid_request' | 'unauthorised', message: string) =>
      reply({ t: 'error', id: request.id, code, message });
    if (request.t === 'challenge') {
      // Windows clients prove the pipe's server before sending `hello`. Only as
      // the first frame, so it is answered at most once per connection, and it
      // never ends the handshake deadline. A POSIX owner never answers, so it
      // never creates the home's ipc-key.
      if (this.platform !== 'win32' || !first) {
        fail('invalid_request', 'Runtime challenge is not accepted here');
        return;
      }
      const scope = `runtime:${this.launch.identity.runtime_id}`;
      reply({ t: 'proven', id: request.id, proof: ipcProof(this.home, scope, request.challenge) });
      return;
    }
    // Any holder of the launch secret may stop the owner, as a same-user
    // SIGTERM may. It never binds or replaces the current controller.
    if (!this.authorises(request)) {
      fail('unauthorised', 'Runtime authority rejected');
      return;
    }
    reply({ t: 'ok', id: request.id });
    if (this.shutdownRequested) return;
    this.shutdownRequested = true;
    if (this.startup === 'running') this.onShutdown();
  }
}
