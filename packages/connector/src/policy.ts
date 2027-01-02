import {
  REMOTE_POLICY,
  pushPreferenceSchema,
  type PushPreference,
  createSessionRequestSchema,
  patchSessionRequestSchema,
  pasteImageRequestSchema,
  imageUploadRequestSchema,
  type ImageUploadRequest,
  wsClientMessageSchema,
  type RemoteMessage,
  hostMaintenanceCommandSchema,
  onlineHostUpdateRequestSchema,
  type HostMaintenanceCommand,
  type WsClientMessage,
  type WsServerMessage,
} from '@puddle/shared';

const hex = '[a-f0-9]{10}';
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const routes: ReadonlyArray<readonly [string, RegExp, readonly string[]]> = [
  ['GET', /^\/api\/host\/updates$/, ['id', 'components']],
  ['POST', /^\/api\/host\/updates$/, []],
  ['POST', /^\/api\/notifications\/(push|test)$/, []],
  ['GET', /^\/api\/(version|release-notes|host|config|agents|profiles|repos)$/, []],
  ['GET', /^\/api\/accounts$/, ['profile']],
  ['GET', new RegExp(`^/api/profiles/${hex}/(settings|state)$`), []],
  ['GET', /^\/api\/projects$/, ['profile']],
  ['GET', /^\/api\/projects\/catalogue$/, ['profile']],
  ['GET', new RegExp(`^/api/projects/${hex}$`), []],
  ['GET', /^\/api\/sessions$/, ['project', 'profile', 'status']],
  ['GET', new RegExp(`^/api/sessions/${uuid}$`), []],
  ['GET', /^\/api\/repos\/[0-9]+\/(branches|worktrees)$/, []],
  ['POST', /^\/api\/sessions$/, []],
  ['PATCH', new RegExp(`^/api/sessions/${uuid}$`), []],
  ['POST', new RegExp(`^/api/sessions/${uuid}/(resume|kill|archive|unarchive)$`), []],
  ['POST', new RegExp(`^/api/projects/${hex}/conversations/refresh$`), []],
  // Read-only directory browsing uses the daemon's existing validated root override.
  // Preview assets use bounded JSON too; raw media, downloads and writes stay denied.
  [
    'GET',
    new RegExp(`^/api/worktrees/${uuid}/(tree|file|resolve|preview-asset)$`),
    ['path', 'root'],
  ],
  // Images only: daemon-generated names under this placement's .puddle/pastes/.
  // No caller-selected destination, root override, multipart or general file writes.
  // The paste schema's optional `destination` (fork 62, chat attachments into uploads/)
  // is refused below in any body that carries the key, until the remote review (C33).
  ['POST', new RegExp(`^/api/worktrees/${uuid}/paste$`), []],
  // Connector-owned staging, restricted to the same placement image-paste destination.
  ['POST', new RegExp(`^/api/worktrees/${uuid}/paste-upload$`), []],
  [
    'GET',
    new RegExp(
      `^/api/worktrees/${uuid}/(diff|git-status|git-repositories|index-file|git-original|file-at|log)$`,
    ),
    ['path', 'root', 'against', 'area', 'ref', 'limit', 'skip'],
  ],
  ['GET', new RegExp(`^/api/worktrees/${uuid}/show/[a-f0-9]{4,40}$`), ['root']],
];

/** This table is the entire remote HTTP surface. No prefix-based forwarding. */
export function permittedRequest(
  message: Extract<RemoteMessage, { t: 'request' }>,
  maintenanceAllowed = false,
): {
  method: string;
  path: string;
  body?: string;
  upload?: ImageUploadRequest;
  notification?: PushPreference | 'test';
  maintenance?: HostMaintenanceCommand;
} {
  // eslint-disable-next-line no-control-regex -- Reject control characters at the trust boundary.
  if (!message.path.startsWith('/api/') || /[\\#\u0000-\u0020]/.test(message.path))
    throw new Error('Remote operation is not available');
  const url = new URL(message.path, 'http://127.0.0.1');
  // Reject normalisation tricks instead of checking one path and sending another.
  if (url.origin !== 'http://127.0.0.1' || url.pathname !== message.path.split('?')[0])
    throw new Error('Invalid remote path');
  const route = routes.find(
    ([method, pattern]) => method === message.method && pattern.test(url.pathname),
  );
  if (!route) throw new Error('Remote operation is not available');
  const keys = [...url.searchParams.keys()];
  if (new Set(keys).size !== keys.length || keys.some((key) => !route[2].includes(key)))
    throw new Error('Invalid remote parameters');
  let body: unknown;
  let notification: PushPreference | 'test' | undefined;
  let upload: ImageUploadRequest | undefined;
  let maintenance: HostMaintenanceCommand | undefined;
  if (url.pathname === '/api/host/updates') {
    if (!maintenanceAllowed) throw new Error('Host updates require host-approved device access');
    if (message.method === 'GET') {
      if (message.body !== undefined) throw new Error('This operation has no request body');
      if (url.searchParams.has('components') && url.searchParams.get('components') !== '1')
        throw new Error('Invalid component catalogue request');
      maintenance = hostMaintenanceCommandSchema.parse({
        action: 'status',
        ...(url.searchParams.get('components') === '1' ? { include_component_releases: true } : {}),
        ...(url.searchParams.has('id') ? { id: url.searchParams.get('id') } : {}),
      });
    } else {
      maintenance = onlineHostUpdateRequestSchema.parse(message.body);
      body = maintenance;
    }
  } else if (url.pathname === '/api/notifications/push') {
    notification = pushPreferenceSchema.parse(message.body);
    body = notification;
  } else if (url.pathname === '/api/notifications/test') {
    if (message.body !== undefined) throw new Error('This operation has no request body');
    notification = 'test';
  } else if (message.method === 'POST' && url.pathname === '/api/sessions') {
    // The creation schema's optional `model` and `effort` (fork 63, chat-mode C28)
    // stay local/SSH until the remote review (C33), whatever their value.
    const raw = message.body;
    if (
      raw !== null &&
      typeof raw === 'object' &&
      (Object.hasOwn(raw, 'model') || Object.hasOwn(raw, 'effort'))
    )
      throw new Error('Choosing a model is not available remotely');
    body = createSessionRequestSchema.parse(raw);
  } else if (message.method === 'PATCH') body = patchSessionRequestSchema.parse(message.body);
  else if (message.method === 'POST' && url.pathname.endsWith('/paste')) {
    const raw = message.body;
    if (raw !== null && typeof raw === 'object' && Object.hasOwn(raw, 'destination'))
      throw new Error('Attachments are not available remotely');
    body = pasteImageRequestSchema.strict().parse(raw);
  } else if (message.method === 'POST' && url.pathname.endsWith('/paste-upload')) {
    if (url.pathname.split('/')[3] === '00000000-0000-0000-0000-000000000000')
      throw new Error('A placement is required for image uploads');
    upload = imageUploadRequestSchema.parse(message.body);
    body = upload;
  } else if (message.body !== undefined) throw new Error('This operation has no request body');
  const encoded = body === undefined ? undefined : JSON.stringify(body);
  if (encoded && Buffer.byteLength(encoded) > REMOTE_POLICY.requestBytes)
    throw new Error('Request is too large');
  return {
    method: message.method,
    path: url.pathname + url.search,
    body: encoded,
    ...(upload ? { upload } : {}),
    ...(notification ? { notification } : {}),
    ...(maintenance ? { maintenance } : {}),
  };
}

/**
 * Daemon events a remote device may receive. Profile access already filters
 * them by lease; this refuses again what stays local/SSH: pending prompts
 * (fork 60) until the reviewed remote package (chat-mode C33).
 */
export function permittedEvent(message: WsServerMessage): WsServerMessage | null {
  if (message.t === 'agent-prompt') return null;
  // A login's ending (fork 83) is for the local/SSH login dialog. The flag
  // change itself arrives as its own account message.
  if (message.t === 'account' && message.login_state !== undefined) return null;
  // History imports (fork 87), search coverage (fork 89) and continues (fork 96) are
  // local/SSH only; the daemon never sends them to a remote lease.
  if (
    message.t === 'history-import' ||
    message.t === 'history-changed' ||
    message.t === 'history-index' ||
    message.t === 'history-continue'
  )
    return null;
  return message;
}

/** Remote terminals address placements only: no account-login or home stream. */
export function permittedTerminal(value: unknown): WsClientMessage {
  const message = wsClientMessageSchema.parse(value);
  switch (message.t) {
    case 'attach':
      if (message.paged || message.redraw || message.pace || message.resume)
        throw new Error('SSH terminal extensions are not available remotely');
      break;
    case 'stdin':
    case 'resize':
    case 'detach':
    case 'spawn-shell':
    case 'kill-shell':
    case 'subscribe-status':
    case 'theme':
      break;
    default:
      // A new daemon message must receive an explicit remote policy review.
      throw new Error('Remote terminal operation is not available');
  }
  if ('session' in message && !new RegExp(`^${uuid}$`).test(message.session))
    throw new Error('A placement terminal is required');
  if (message.t === 'stdin' && Buffer.byteLength(message.data) > REMOTE_POLICY.requestBytes)
    throw new Error('Terminal input is too large');
  return message;
}
