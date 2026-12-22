import { runtimeAgentCapabilities, type RuntimeAgentCapabilities } from '@puddle/shared';
import { defaultAdapters } from '../../agents/defaults.js';

/**
 * This build's own `RUNTIME_AGENT_CAPABILITIES.json` (`puddler
 * --agent-capabilities`), listing every adapter its owner registers (K23), so
 * a daemon can tell whether the selected release launches a given agent, and
 * every adapter with a `launchOptions` catalogue (peer agents X3), whose model
 * and effort this build's owner passes on.
 */
export function ownRuntimeAgentCapabilities(version: string): RuntimeAgentCapabilities {
  return runtimeAgentCapabilities(
    version,
    defaultAdapters.map((adapter) => adapter.id),
    defaultAdapters.filter((adapter) => adapter.launchOptions).map((adapter) => adapter.id),
  );
}
