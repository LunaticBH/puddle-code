import {
  huddleSpawnRequestSchema,
  puddlangSpawnSchema,
  type HuddleComponent,
  type HuddleRevisionActivation,
  type PuddlangSpawn,
} from '@puddle/shared';
import { huddleAgentWorktree } from '../bindings.js';

/** A script may choose only resources explicitly retained for this node's activation. */
export function huddleBoundSpawn(
  component: HuddleComponent,
  activation: HuddleRevisionActivation,
  node: string,
  projectId: string,
  raw: PuddlangSpawn,
) {
  const options = puddlangSpawnSchema.parse(raw);
  const worktree = huddleAgentWorktree(component, activation, node);
  if (options.path || options.project !== projectId || options.worktree !== worktree)
    throw new Error(
      'Spawn requires the declared project and exact worktree; path defaults are unavailable',
    );
  const bindings = activation.bindings[node] ?? {};
  const declared = (editor: 'account' | 'project' | 'agent', value: string) => {
    if (
      !Object.entries(component.parameters).some(
        ([name, parameter]) => parameter.editor === editor && bindings[name] === value,
      )
    )
      throw new Error(`Spawn ${editor} must match a declared resource binding`);
  };
  if (options.account === undefined || !/^[1-9][0-9]*$/.test(String(options.account)))
    throw new Error('Spawn requires an explicit resolved account id');
  declared('account', String(options.account));
  declared('agent', options.agent);
  declared('project', projectId);
  // Skipping needs a true `permissions` binding, which Start or Apply checked
  // against the node's account (A6). The host checks it again at creation.
  if (
    options.skip_permissions === true &&
    !Object.entries(component.parameters).some(
      ([name, parameter]) => parameter.editor === 'permissions' && bindings[name] === 'true',
    )
  )
    throw new Error('Spawn skip_permissions must match a declared permissions binding');
  // A model or effort must equal a declared binding of that editor, which Start
  // or Apply checked against the node's account (X6). The host checks it again.
  const launchOption = (editor: 'model' | 'effort', value: string | undefined) => {
    if (
      value !== undefined &&
      !Object.entries(component.parameters).some(
        ([name, parameter]) => parameter.editor === editor && bindings[name] === value,
      )
    )
      throw new Error(`Spawn ${editor} must match a declared ${editor} binding`);
  };
  launchOption('model', options.model);
  launchOption('effort', options.effort);
  return huddleSpawnRequestSchema.parse({
    projectId,
    worktree,
    accountId: Number(options.account),
    agent: options.agent,
    mode: options.mode ?? 'interactive',
    title: options.title ?? component.title,
    // Absent unless true, so a request that does not skip keeps its earlier shape.
    ...(options.skip_permissions === true ? { skipPermissions: true as const } : {}),
    ...(options.model === undefined ? {} : { model: options.model }),
    ...(options.effort === undefined ? {} : { effort: options.effort }),
  });
}
