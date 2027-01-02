import { displayBuildVersion } from '@puddle/shared/node';
import { SELF_PROTOCOL } from '@puddle/shared';

/**
 * The native About panel: the build label, and the application protocol with the fork protocol
 * counter beside it (docs/roadmap/fork-protocol-counter.md D12). Display only. The desktop
 * installation record keeps the application protocol alone.
 */
export function aboutPanelOptions(appVersion: string): {
  applicationVersion: string;
  version: string;
} {
  return {
    applicationVersion: displayBuildVersion(appVersion),
    version: `Protocol ${SELF_PROTOCOL.major}.${SELF_PROTOCOL.minor}, fork ${SELF_PROTOCOL.fork}`,
  };
}
