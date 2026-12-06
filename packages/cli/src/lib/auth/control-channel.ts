import { hostControlHelper } from './host-control-helper.js';
import { CliError } from '../types.js';
import { randomUUID } from 'node:crypto';
import { connect } from 'node:net';
import { ipcPath, checkIpcEndpoint } from '@puddle/shared/node';
import {
  CONTROL_MAX_BYTES,
  controlResponseSchema,
  hostUpdateControlRequestSchema,
  hostUpdateControlResponseSchema,
  hostUpdateCommandSchema,
  serializeHostUpdateCommand,
  type HostInspection,
  type HostUpdateReply,
  type HostUpdateCommand,
  type HostUpdateOperation,
} from '@puddle/shared';
import type { Duplex } from 'node:stream';
import { clientHome } from '../paths.js';
import type { Transport } from '../transport/transport.js';
import { inspectHostLocally } from './host-inspection.js';
import { inspectStoredHostUpdate } from '../host/updates/inspection.js';
import { continueStoredHostUpdate } from '../host/updates/continuation.js';
import { requestParticipatingUpdate } from '../host/updates/channel.js';

export async function openControlChannel(transport: Transport): Promise<Duplex> {
  if (transport.kind === 'local') {
    const path = ipcPath(clientHome(), 'host');
    checkIpcEndpoint(path);
    return connect(path);
  }
  if (!transport.openChannel) throw new Error('Transport has no bidirectional control channel');
  return transport.openChannel(await hostControlHelper(transport));
}
export async function inspectHost(transport: Transport): Promise<HostInspection | null> {
  if (transport.kind === 'local') return inspectHostLocally(clientHome());
  const result = await transport.exec(`${await hostControlHelper(transport)} --inspect`, {
    timeoutMs: 10_000,
  });
  if (Buffer.byteLength(result.stdout) > 256 * 1024) return null;
  try {
    const message = controlResponseSchema.parse(JSON.parse(result.stdout));
    if (message.t === 'error' && message.code === 'rejected')
      throw new CliError('port_in_use', 'The host endpoint rejects its local credential');
    return message.t === 'inspection' ? message : null;
  } catch (err) {
    if (err instanceof CliError) throw err;
    return null;
  }
}

/** The existing bootstrap helper can inspect durable state even when the daemon cannot answer. */
export async function inspectHostUpdate(
  transport: Transport,
  id?: string,
  includeRecovery = false,
): Promise<HostUpdateReply> {
  return requestHostUpdate(transport, {
    action: 'status',
    id,
    ...(includeRecovery ? { include_recovery: true } : {}),
  });
}

/** Explicit trusted-host continuation; never a fallback after an uncertain live mutation. */
export async function continueHostUpdate(
  transport: Transport,
  reference: Pick<HostUpdateOperation, 'id' | 'revision'>,
  participation?: { signal: AbortSignal; authorised: () => boolean },
): Promise<HostUpdateReply> {
  if (participation) {
    const valid = () => !participation.signal.aborted && participation.authorised();
    if (!valid()) throw new Error('Host recovery authority expired');
    const command = hostUpdateCommandSchema.parse({
      action: 'recover',
      strategy: 'continue',
      reference,
    });
    if (transport.kind === 'local')
      return continueStoredHostUpdate(clientHome(), command, participation);
    if (!transport.openChannel) throw new Error('Transport has no bidirectional control channel');
    const executable = await hostControlHelper(transport);
    if (!valid()) throw new Error('Host recovery authority expired');
    return requestParticipatingUpdate(
      transport.openChannel(`${executable} --participating-update`),
      command,
      participation.signal,
      valid,
    );
  }
  return requestHostUpdate(transport, { action: 'recover', strategy: 'continue', reference });
}

async function requestHostUpdate(
  transport: Transport,
  command: HostUpdateCommand,
): Promise<HostUpdateReply> {
  const request = hostUpdateControlRequestSchema.parse({
    t: 'host-update',
    request_id: randomUUID(),
    command,
  });
  const continuing = command.action === 'recover' && command.strategy === 'continue';
  if (transport.kind === 'local')
    return continuing
      ? continueStoredHostUpdate(clientHome(), request.command)
      : inspectStoredHostUpdate(clientHome(), request.command);
  const result = await transport.exec(
    `${await hostControlHelper(transport)} ${continuing ? '--continue-update' : '--updates'}`,
    {
      stdin:
        JSON.stringify({ ...request, command: serializeHostUpdateCommand(request.command) }) + '\n',
      timeoutMs: continuing ? 135_000 : 10_000,
    },
  );
  if (result.code !== 0 || Buffer.byteLength(result.stdout) > CONTROL_MAX_BYTES)
    throw new CliError(
      'upgrade_failed',
      'Host update reply unavailable; inspect the exact operation before another action',
    );
  try {
    const reply = hostUpdateControlResponseSchema.parse(JSON.parse(result.stdout));
    if (reply.request_id !== request.request_id) throw new Error('Mismatched inspection reply');
    return reply.result;
  } catch {
    throw new CliError('upgrade_failed', 'Invalid recorded host update inspection');
  }
}
