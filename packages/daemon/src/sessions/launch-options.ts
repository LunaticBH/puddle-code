import {
  effortsFor,
  type AgentEffort,
  type AgentLaunchOptions,
  type AgentModel,
  type CreateSessionRequest,
  type EffortUnsupportedDetails,
} from '@puddle/shared';
import type { AgentAdapter } from '../agents/adapter.js';
import { ApiError } from '../http/errors.js';

/** A session's stored model and effort (SPEC §5, "Model and effort"). Null is the default. */
export interface LaunchChoice {
  model: AgentModel | null;
  effort: AgentEffort | null;
}

/**
 * Refuses an effort the agent does not take with the chosen model (peer agents
 * X2, fork 104): 400 `effort_unsupported` naming the efforts it takes. The list is
 * the catalogue's own for that model, else the adapter's, and the union of every
 * listed level for a model the catalogue does not name (`effortsFor`). A model
 * stays free text, so a model the agent refuses fails at launch instead.
 */
export function checkEffort(
  displayName: string,
  catalogue: AgentLaunchOptions,
  choice: LaunchChoice,
): void {
  if (choice.effort === null) return;
  const efforts = effortsFor(catalogue, choice.model);
  if (efforts.includes(choice.effort)) return;
  const allowed = efforts.length ? `It takes ${efforts.join(', ')}` : 'It takes no effort level';
  throw ApiError.badRequest(
    'effort_unsupported',
    `${displayName} cannot be launched with ${choice.effort} effort${
      choice.model ? ` on ${choice.model}` : ''
    }. ${allowed}.`,
    { efforts } satisfies EffortUnsupportedDetails,
  );
}

/**
 * Checks a requested choice before anything is created. An agent without a
 * catalogue cannot take one (400). An effort outside the agent's own list for
 * the model is refused (400 `effort_unsupported`, `checkEffort`). A selected
 * runtime release that does not name this agent (peer agents X3) would drop
 * it without an error, so it is refused and nothing is stored (409).
 * `supported` is asked, with the adapter's id, only when there is a choice the
 * agent takes.
 */
export function checkLaunchOptions(
  adapter: AgentAdapter,
  input: Pick<CreateSessionRequest, 'model' | 'effort'>,
  supported: (agent: string) => boolean,
): LaunchChoice {
  const choice = { model: input.model ?? null, effort: input.effort ?? null };
  if (choice.model === null && choice.effort === null) return choice;
  if (!adapter.launchOptions)
    throw ApiError.badRequest(
      'launch_options_unsupported',
      `${adapter.displayName} cannot be launched with a model or effort`,
    );
  checkEffort(adapter.displayName, adapter.launchOptions, choice);
  if (!supported(adapter.id))
    throw ApiError.conflict(
      'launch_options_unsupported',
      'Update the runtime to choose a model or effort',
    );
  return choice;
}

/** The `LaunchOpts` fields for a choice: only set values, and only for an agent that honours them. */
export function launchFields(
  adapter: AgentAdapter,
  choice: LaunchChoice,
): { model?: AgentModel; effort?: AgentEffort } {
  if (!adapter.launchOptions) return {};
  return {
    ...(choice.model ? { model: choice.model } : {}),
    ...(choice.effort ? { effort: choice.effort } : {}),
  };
}
