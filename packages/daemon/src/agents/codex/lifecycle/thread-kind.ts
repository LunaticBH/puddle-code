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

export function confirmedFork(
  request: PendingRequest | undefined,
  message: JsonRpcMessage,
  active: string | null,
) {
  const record = message.result?.['thread'];
  if (
    !request?.detachedFork ||
    !active ||
    request.parentRef !== active ||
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
    thread['forkedFromId'] === active
    ? { parent: active, child }
    : null;
}
