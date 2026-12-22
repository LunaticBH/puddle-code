import type { AgentSettings, AgentSettingsRequest, Session } from '@puddle/shared';
import type { AgentAdapter } from '../agents/adapter.js';
import { ApiError } from '../http/errors.js';
import { checkEffort } from './launch-options.js';

/**
 * A session's stored model and effort as the agent settings route shows them
 * (SPEC §5, "Model and effort"; roadmap chat-mode C29). `supported` reads
 * whether the selected runtime release honours a choice for the adapter's id
 * (peer agents X3), as creation does.
 */
export function agentSettingsOf(
  session: Session,
  adapter: AgentAdapter | null,
  supported: (agent: string) => boolean,
): AgentSettings {
  const stored = { model: session.agent_model ?? null, effort: session.agent_effort ?? null };
  if (session.kind !== 'agent' || !adapter?.launchOptions)
    return { ...stored, choose: 'agent_unsupported' };
  return {
    ...stored,
    choose: supported(adapter.id) ? 'available' : 'runtime_outdated',
    launch_options: adapter.launchOptions,
  };
}

/**
 * Checks a replacement before anything is stored. A terminal or huddle has no
 * agent to launch (400). An agent without a catalogue takes only the defaults
 * (400). An effort outside the agent's own list for the model is refused with
 * 400 `effort_unsupported` (peer agents X2, `checkEffort`), as creation does. A
 * selected runtime release that does not name this agent (peer agents X3)
 * would drop a choice without an error, so only clearing both is accepted then
 * (409): a session that resume refuses for its stored choice can always be
 * cleared.
 */
export function checkAgentSettings(
  session: Session,
  adapter: AgentAdapter | null,
  request: AgentSettingsRequest,
  supported: (agent: string) => boolean,
): void {
  if (session.kind !== 'agent')
    throw ApiError.badRequest(
      'launch_options_unsupported',
      'This session has no agent to launch with a model or effort',
    );
  if (request.model === null && request.effort === null) return;
  if (!adapter?.launchOptions)
    throw ApiError.badRequest(
      'launch_options_unsupported',
      'This agent cannot be launched with a model or effort',
    );
  checkEffort(adapter.displayName, adapter.launchOptions, request);
  if (!supported(adapter.id))
    throw ApiError.conflict(
      'launch_options_unsupported',
      'Update the runtime to choose a model or effort',
    );
}
