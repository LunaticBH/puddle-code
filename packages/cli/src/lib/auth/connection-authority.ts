import {
  HostControlClient,
  homeHostProof,
  type HostUpdateConnectionScope,
  type ServerProof,
} from '@puddle/shared/node/host-control';
import { clientHome } from '../paths.js';
import type { Transport } from '../transport/transport.js';
import { CliError } from '../types.js';
import { openControlChannel } from './control-channel.js';
export type { AuthorityState, ConnectionAuthority } from '@puddle/shared/node/host-control';

/**
 * What a client of `transport`'s host pipe must see before it believes the
 * server (fork 72). A local transport connects to this machine's pipe itself,
 * which on Windows any local user could be serving. Over SSH the helper on
 * the host connects, and checks the proof there.
 */
export function hostControlProof(
  transport: Transport,
  platform: NodeJS.Platform = process.platform,
): ServerProof | undefined {
  return transport.kind === 'local' ? homeHostProof(clientHome(), platform) : undefined;
}

/** The local/SSH shell is itself the participating client. */
export class HostConnection extends HostControlClient {
  constructor(transport: Transport) {
    super(
      () => openControlChannel(transport),
      true,
      (code, message) => new CliError(code, message),
      undefined,
      undefined,
      undefined,
      hostControlProof(transport),
    );
  }
}
export async function acquireAuthority(transport: Transport): Promise<HostConnection> {
  const authority = new HostConnection(transport);
  try {
    await authority.establish();
    return authority;
  } catch (err) {
    authority.close();
    throw err;
  }
}

/** Trusted local/SSH upgrade only; it cannot supply browser/API credentials or resources. */
export async function acquireHostUpdateAuthority(
  transport: Transport,
  scope: HostUpdateConnectionScope,
): Promise<Pick<HostControlClient, 'generation' | 'state' | 'hostUpdate' | 'close'>> {
  const authority = new HostControlClient(
    () => openControlChannel(transport),
    true,
    (code, message) => new CliError(code, message),
    undefined,
    undefined,
    scope,
    hostControlProof(transport),
  );
  try {
    await authority.establish();
    return authority;
  } catch (error) {
    authority.close();
    throw error;
  }
}
