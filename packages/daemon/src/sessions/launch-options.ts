import type { AgentEffort, AgentModel, CreateSessionRequest } from '@puddle/shared';
import type { AgentAdapter } from '../agents/adapter.js';
import { ApiError } from '../http/errors.js';

/** A session's stored model and effort (SPEC §5, "Model and effort"). Null is the default. */
export interface LaunchChoice {
  model: AgentModel | null;
  effort: AgentEffort | null;
}

/**
 * Checks a requested choice before anything is created. An agent without a
 * catalogue cannot take one (400). A selected runtime release that does not
 * declare `launchOptions: 1` would drop it without an error, so it is refused
 * and nothing is stored (409). `supported` is asked only when there is a choice.
 */
export function checkLaunchOptions(
  adapter: AgentAdapter,
  input: Pick<CreateSessionRequest, 'model' | 'effort'>,
  supported: () => boolean,
): LaunchChoice {
  const choice = { model: input.model ?? null, effort: input.effort ?? null };
  if (choice.model === null && choice.effort === null) return choice;
  if (!adapter.launchOptions)
    throw ApiError.badRequest(
      'launch_options_unsupported',
      `${adapter.displayName} cannot be launched with a model or effort`,
    );
  if (!supported())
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
