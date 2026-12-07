import {
  frontendRemoteRequestSchema,
  profileId,
  frontendRemoteStatusSchema,
  remoteAdminResponseSchema,
  type FrontendRemoteRequest,
  type FrontendRemoteStatus,
  type RemoteAdminResponse,
} from '@puddle/shared';
import { hostPaths } from '../paths.js';
import type { Transport } from '../transport/transport.js';

const binary = `${hostPaths.current}/bin/node ${hostPaths.current}/daemon/connector.mjs`;

/** Fixed host commands only; browser values travel exclusively through JSON stdin. */
export class RemoteAccessControl {
  constructor(private readonly transport: Transport) {}

  private async capabilities(): Promise<{
    availability: FrontendRemoteStatus['availability'];
    canDeleteRegistration: boolean;
    canManageMaintenance: boolean;
  }> {
    const result = await this.transport.exec(
      `if test -f ${hostPaths.current}/daemon/connector.mjs; then ${binary} --version; else exit 44; fi`,
      { timeoutMs: 10_000, purpose: 'inspect the remote access connector' },
    );
    if (result.code === 44)
      return {
        availability: 'not_installed',
        canDeleteRegistration: false,
        canManageMaintenance: false,
      };
    if (result.code !== 0)
      throw new Error('Host control is unavailable. Check the host connection.');
    return {
      // Existing hosts advertise the original capability marker.
      availability: /(?:frontend|cockpit) controls 2/.test(result.stdout)
        ? 'ready'
        : 'upgrade_required',
      canDeleteRegistration: result.stdout.includes('delete registration 1'),
      canManageMaintenance: result.stdout.includes('maintenance grants 1'),
    };
  }

  async status(profile: string): Promise<FrontendRemoteStatus> {
    profileId.parse(profile);
    const capabilities = await this.capabilities();
    if (capabilities.availability !== 'ready')
      return {
        ...capabilities,
        configured: false,
        enabled: false,
        connected: false,
        supervisor: null,
        devices: [],
      };
    const result = await this.transport.exec(`${binary} --inspect`, {
      timeoutMs: 10_000,
      stdin: JSON.stringify({ profile }) + '\n',
    });
    if (result.code !== 0) throw new Error('Could not read remote access status on this host.');
    return frontendRemoteStatusSchema.parse({ ...JSON.parse(result.stdout), ...capabilities });
  }

  async request(
    value: FrontendRemoteRequest,
    authorised: () => boolean,
    profile: string,
  ): Promise<RemoteAdminResponse> {
    const request = frontendRemoteRequestSchema.parse(value);
    profileId.parse(profile);
    const capabilities = await this.capabilities();
    if (capabilities.availability !== 'ready')
      throw new Error('Upgrade the daemon on this host to manage remote access here.');
    if (request.t === 'delete_registration' && !capabilities.canDeleteRegistration)
      throw new Error('Upgrade the daemon on this host to delete its remote registration.');
    if (request.t === 'maintenance' && !capabilities.canManageMaintenance)
      throw new Error('Upgrade the daemon on this host to manage browser maintenance permissions.');
    if (!authorised()) throw new Error('Browser authorisation expired before dispatch.');
    const flag =
      request.t === 'enable' ? '--configure' : request.t === 'reset' ? '--reset' : '--admin';
    const payload =
      request.t === 'enable'
        ? { profile, setup: { ...request.registration, managed: true } }
        : request.t === 'reset'
          ? { profile }
          : { profile, request };
    const result = await this.transport.exec(`${binary} ${flag}`, {
      stdin: JSON.stringify(payload) + '\n',
      timeoutMs: 30_000,
    });
    // Do not reflect subprocess output: it can contain a registration code or invitation.
    if (result.code !== 0)
      throw new Error(
        request.t === 'enable'
          ? 'Could not enable remote access. Check the origins, an unused registration code and persistent host supervision. Refresh status before retrying.'
          : 'The host operation failed or was interrupted. Refresh status before retrying.',
      );
    if (request.t === 'reset') return { enabled: false, connected: false };
    const response = remoteAdminResponseSchema.parse(JSON.parse(result.stdout));
    if (response.error) throw new Error(response.error);
    return response;
  }
}
