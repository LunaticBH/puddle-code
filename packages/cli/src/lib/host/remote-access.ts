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
import type { WindowsHostOps } from './windows/ops.js';

const binary = `${hostPaths.current}/bin/node ${hostPaths.current}/daemon/connector.mjs`;

/** A selection the probe may quote back to the host shell: a relative or absolute tree path. */
const SAFE_SELECTION = /^[A-Za-z0-9._~/+-]{1,200}$/;

interface Capabilities {
  availability: FrontendRemoteStatus['availability'];
  canDeleteRegistration: boolean;
  canManageMaintenance: boolean;
}

/** Fixed host commands only; browser values travel exclusively through JSON stdin. */
export class RemoteAccessControl {
  /**
   * `windows` is the host's Windows operations (host/windows/ops.ts), null
   * for a POSIX host. Remote access on a Windows host arrives with the
   * connector's Windows support (stage 4 plan, S4-13); until then its status
   * reads as not installed and every change is refused before any host
   * command, since nothing POSIX may run there.
   */
  constructor(
    private readonly transport: Transport,
    private readonly windows: WindowsHostOps | null = null,
  ) {}

  /**
   * The selected connector's answer, kept for this frontend process and keyed on the tree that
   * `bin/current` selects (roadmap responsiveness L5). Published trees are never overwritten,
   * so the answer holds until the selection changes, which the probe checks on every call.
   */
  private cached: { selected: string; capabilities: Capabilities } | null = null;

  private async capabilities(): Promise<Capabilities> {
    if (this.windows !== null)
      return {
        availability: 'not_installed',
        canDeleteRegistration: false,
        canManageMaintenance: false,
      };
    const cached = this.cached;
    // Starting the connector costs a node start on the host. The probe always reads the
    // selection, and skips --version when it is the one the cached answer came from.
    const version = cached
      ? `if test -n "$s" && test "$s" = '${cached.selected}'; then echo unchanged; else ${binary} --version; fi`
      : `${binary} --version`;
    const result = await this.transport.exec(
      `if test -f ${hostPaths.current}/daemon/connector.mjs; then s=$(readlink ${hostPaths.current} 2>/dev/null); printf 'selected %s\\n' "$s"; ${version}; else exit 44; fi`,
      { timeoutMs: 10_000, purpose: 'inspect the remote access connector' },
    );
    if (result.code === 44) {
      this.cached = null;
      return {
        availability: 'not_installed',
        canDeleteRegistration: false,
        canManageMaintenance: false,
      };
    }
    if (result.code !== 0) {
      this.cached = null;
      throw new Error('Host control is unavailable. Check the host connection.');
    }
    const [first = '', ...rest] = result.stdout.split('\n');
    const selected = first.startsWith('selected ') ? first.slice('selected '.length).trim() : '';
    const answer = first.startsWith('selected ') ? rest.join('\n') : result.stdout;
    if (cached && answer.trim() === 'unchanged' && selected === cached.selected)
      return cached.capabilities;
    const capabilities: Capabilities = {
      // Existing hosts advertise the original capability marker.
      availability: /(?:frontend|cockpit) controls 2/.test(answer) ? 'ready' : 'upgrade_required',
      canDeleteRegistration: answer.includes('delete registration 1'),
      canManageMaintenance: answer.includes('maintenance grants 1'),
    };
    this.cached = SAFE_SELECTION.test(selected) ? { selected, capabilities } : null;
    return capabilities;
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
    if (this.windows !== null)
      throw new Error('Remote access cannot be managed on Windows hosts yet.');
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
