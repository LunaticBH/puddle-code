import { supportsForkFeature, type PeerProtocol } from '@puddle/shared';

/** The application version whose daemon seeds and applies sharedAgentConfig. */
export const SHARED_AGENT_CONFIG_FEATURE = { fork: 48 } as const;

/**
 * Whether the connected host acts on the shared agent config setting. An older
 * daemon keeps the key but does nothing with it, so the switch stays hidden.
 */
export function supportsSharedAgentConfig(protocol: PeerProtocol | null | undefined): boolean {
  return supportsForkFeature(protocol, SHARED_AGENT_CONFIG_FEATURE);
}
