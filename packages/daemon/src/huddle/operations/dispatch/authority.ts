import {
  canonicalHuddleJson,
  type HuddleAgentOperation,
  type RuntimeIdentity,
  type HuddleSpawnOperation,
  type HuddleLifecycleOperation,
} from '@puddle/shared';
import type { RuntimeBinding } from '../../../db/stores/runtimes.js';
import type { HuddleOwnerClient } from '../../../runtime/huddle/transport/client.js';
import { HuddleRevisionStore } from '../../../runtime/huddle/state/revisions.js';
import { huddleBindingLaunch } from '../../../runtime/huddle/ownership/binding.js';
import { runtimeBindingIdentity } from '../../../runtime/transport/connections.js';

/** Historical operations keep their original caller; descendants may only observe them. */
function operationOwner(
  home: string,
  binding: RuntimeBinding,
  client: HuddleOwnerClient,
  owner: RuntimeIdentity,
) {
  if (
    !client.state ||
    canonicalHuddleJson(client.state.identity) !==
      canonicalHuddleJson(runtimeBindingIdentity(binding))
  )
    return false;
  if (canonicalHuddleJson(owner) === canonicalHuddleJson(client.state!.identity)) return true;
  if (client.state?.capabilities.recovery !== 1) return false;
  const recovery = huddleBindingLaunch(home, binding).recovery;
  return (
    !!recovery &&
    [recovery.source, ...recovery.ancestors].some(
      (source) => canonicalHuddleJson(source) === canonicalHuddleJson(owner),
    )
  );
}

/** Only the authenticated owner's retained invocation can request host operations. */
export function validateHuddleOperation(
  home: string,
  binding: RuntimeBinding,
  client: HuddleOwnerClient,
  operation: HuddleAgentOperation,
) {
  if (
    binding.role !== 'huddle' ||
    client.state?.capabilities.operations !== 2 ||
    !operationOwner(home, binding, client, operation.scope.owner) ||
    operation.scope.target.projectId !== binding.project_id
  )
    throw new Error('Huddle operation differs from its authenticated owner scope');
  const snapshot = new HuddleRevisionStore(home, binding.runtime_id, binding.huddle_id!).read(
    operation.scope.revision,
  );
  const node = snapshot.definition.nodes.find((node) => node.id === operation.node);
  const component = snapshot.components[operation.node];
  if (
    !node ||
    !component ||
    !['script', 'readout'].includes(component.category) ||
    !component.capabilities.includes('sessions') ||
    component.parameters.worktree?.editor !== 'worktree' ||
    (!Object.values(component.parameters).some((parameter) => parameter.editor === 'session') &&
      client.state.capabilities.spawns !== 1)
  )
    throw new Error('Retained node did not declare agent operations');
  // The independent owner resolved the handle against this invocation's retained
  // activation bindings or execution-owned spawn results. Host dispatch additionally
  // rechecks live DB scope and incarnation; worker-provided handles are never direct authority.
}

export function validateHuddleSpawn(
  home: string,
  binding: RuntimeBinding,
  client: HuddleOwnerClient,
  operation: HuddleSpawnOperation,
) {
  if (
    binding.role !== 'huddle' ||
    client.state?.capabilities.spawns !== 1 ||
    client.state.capabilities.operations !== 2 ||
    !operationOwner(home, binding, client, operation.scope.owner) ||
    operation.request.projectId !== binding.project_id
  )
    throw new Error('Huddle spawn differs from its authenticated owner scope');
  const snapshot = new HuddleRevisionStore(home, binding.runtime_id, binding.huddle_id!).read(
    operation.scope.revision,
  );
  const node = snapshot.definition.nodes.find((node) => node.id === operation.node);
  const component = snapshot.components[operation.node];
  if (
    !node ||
    !component ||
    !['script', 'readout'].includes(component.category) ||
    !component.capabilities.includes('sessions') ||
    component.parameters.worktree?.editor !== 'worktree' ||
    !['account', 'project', 'agent'].every((editor) =>
      Object.values(component.parameters).some((parameter) => parameter.editor === editor),
    )
  )
    throw new Error('Retained node did not declare spawn resources');
  // Skipping needs an owner that advertises spawn options and a retained node
  // that opted in through a `permissions` parameter (A6). The account's own
  // gates are checked again when the chat is created.
  const spawnOptions = client.state.capabilities.spawnOptions ?? 0;
  const declares = (editor: 'permissions' | 'model' | 'effort') =>
    Object.values(component.parameters).some((parameter) => parameter.editor === editor);
  if (operation.request.skipPermissions === true && (spawnOptions < 1 || !declares('permissions')))
    throw new Error('Huddle spawn differs from its authenticated owner scope');
  // A model or effort needs spawnOptions 2 and a retained node that declared
  // that editor (X6). Creation checks the account's catalogue and release again.
  if (
    (operation.request.model !== undefined && (spawnOptions < 2 || !declares('model'))) ||
    (operation.request.effort !== undefined && (spawnOptions < 2 || !declares('effort')))
  )
    throw new Error('Huddle spawn differs from its authenticated owner scope');
  // A release in place of a stop (A8) needs an owner that advertises it and a
  // retained revision that chose the policy.
  if (
    operation.policy === 'stop-completed' &&
    (client.state.capabilities.completedCleanup !== 1 ||
      snapshot.definition.execution.cleanup !== 'stop-completed')
  )
    throw new Error('Huddle spawn differs from its authenticated owner scope');
  // The owner matched these resources to its immutable activation. Host admission
  // independently rechecks account/profile/provider and canonical worktree scope.
}

export function validateHuddleLifecycle(
  home: string,
  binding: RuntimeBinding,
  client: HuddleOwnerClient,
  operation: HuddleLifecycleOperation,
) {
  if (
    binding.role !== 'huddle' ||
    client.state?.capabilities.lifecycle !== 1 ||
    !operationOwner(home, binding, client, operation.scope.owner) ||
    operation.request.target.projectId !== binding.project_id
  )
    throw new Error('Lifecycle action differs from its authenticated owner');
  const snapshot = new HuddleRevisionStore(home, binding.runtime_id, binding.huddle_id!).read(
    operation.scope.revision,
  );
  const node = snapshot.definition.nodes.find((node) => node.id === operation.node);
  const component = snapshot.components[operation.node];
  if (
    !node ||
    !component ||
    component.category !== 'script' ||
    component.lifecycle !== operation.request.action ||
    !component.capabilities.includes('sessions') ||
    component.parameters.worktree?.editor !== 'worktree' ||
    !Object.values(component.parameters).some((parameter) => parameter.editor === 'session')
  )
    throw new Error('Retained node did not declare this lifecycle action');
}
