import { supportsApplicationFeature } from '@puddle/shared';

/** The application version whose daemon acts on autoContinue and its template. */
export const AUTO_CONTINUE_FEATURE = { major: 28, minor: 43 } as const;

/**
 * Whether the connected host moves sessions at their usage limit. An older
 * daemon keeps the keys but never switches, so the controls stay hidden.
 */
export function supportsAutoContinue(
  protocol: { major: number; minor: number } | null | undefined,
): boolean {
  return supportsApplicationFeature(protocol, AUTO_CONTINUE_FEATURE);
}
