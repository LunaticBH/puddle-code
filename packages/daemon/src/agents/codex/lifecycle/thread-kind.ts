import { sameNativeCwd } from '../../native-cwd.js';
import type { JsonRpcMessage, PendingRequest } from './observations.js';

/** Only a primary user conversation can change the Puddle terminal binding. */
export function auxiliaryCodexThread(value: Record<string, unknown>): boolean {
  return (
    value['ephemeral'] === true ||
    value['attachToSource'] === true ||
    (typeof value['threadSource'] === 'string' && value['threadSource'] !== 'user') ||
    (typeof value['source'] === 'object' &&
      value['source'] !== null &&
      'subAgent' in value['source'])
  );
}

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export function foregroundFork(message: JsonRpcMessage, parent: string | null): boolean {
  const params = message.params;
  return (
    message.id !== undefined &&
    message.method === 'thread/fork' &&
    parent !== null &&
    uuid.test(parent) &&
    params?.['threadId'] === parent &&
    !auxiliaryCodexThread(params) &&
    !params['path'] &&
    !params['lastTurnId'] &&
    !params['beforeTurnId'] &&
    params['deferGoalContinuation'] !== true
  );
}

export function foregroundStart(
  message: JsonRpcMessage,
  active: string | null,
  cwd: string,
  platform: NodeJS.Platform = process.platform,
) {
  const params = message.params;
  const requested = params?.['cwd'];
  return (
    !!active &&
    uuid.test(active) &&
    message.method === 'thread/start' &&
    message.id !== undefined &&
    !!params &&
    !auxiliaryCodexThread(params) &&
    // Windows spells one directory several ways (sameNativeCwd); POSIX is exact.
    (!requested ||
      requested === cwd ||
      (typeof requested === 'string' && sameNativeCwd(requested, cwd, platform)))
  );
}

export function newRootRef(message: JsonRpcMessage) {
  const thread = message.result?.['thread'] as Record<string, unknown> | undefined;
  return !message.error &&
    thread &&
    typeof thread['id'] === 'string' &&
    uuid.test(thread['id']) &&
    !auxiliaryCodexThread(thread) &&
    !thread['section'] &&
    !thread['attachedToThreadId'] &&
    !thread['forkedFromId']
    ? thread['id']
    : null;
}

export function confirmedCreation(
  request: PendingRequest | undefined,
  message: JsonRpcMessage,
  active: string | null,
) {
  const record = message.result?.['thread'];
  if (
    !request ||
    (!request.detachedFork && !request.freshSource) ||
    !active ||
    (request.freshSource ?? request.parentRef) !== active ||
    message.error !== undefined ||
    !record ||
    typeof record !== 'object'
  )
    return null;
  const thread = record as Record<string, unknown>;
  const child = thread['id'];
  return typeof child === 'string' &&
    uuid.test(child) &&
    child !== active &&
    !auxiliaryCodexThread(thread) &&
    !thread['attachedToThreadId'] &&
    (request.freshSource
      ? !thread['forkedFromId'] && !thread['section']
      : thread['forkedFromId'] === active)
    ? { parent: active, child, kind: request.freshSource ? ('fresh' as const) : ('fork' as const) }
    : null;
}
