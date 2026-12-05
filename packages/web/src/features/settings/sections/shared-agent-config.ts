import { supportsApplicationFeature } from '@puddle/shared';

/** The application version whose daemon seeds and applies sharedAgentConfig. */
export const SHARED_AGENT_CONFIG_FEATURE = { major: 28, minor: 38 } as const;

/**
 * Whether the connected host acts on the shared agent config setting. An older
 * daemon keeps the key but does nothing with it, so the switch stays hidden.
 */
export function supportsSharedAgentConfig(
  protocol: { major: number; minor: number } | null | undefined,
): boolean {
  return supportsApplicationFeature(protocol, SHARED_AGENT_CONFIG_FEATURE);
}
