import { supportsForkFeature, type PeerProtocol } from '@puddle/shared';

/** The application version whose daemon acts on autoContinue and its template. */
export const AUTO_CONTINUE_FEATURE = { fork: 53 } as const;

/**
 * Whether the connected host moves sessions at their usage limit. An older
 * daemon keeps the keys but never switches, so the controls stay hidden.
 */
export function supportsAutoContinue(protocol: PeerProtocol | null | undefined): boolean {
  return supportsForkFeature(protocol, AUTO_CONTINUE_FEATURE);
}
