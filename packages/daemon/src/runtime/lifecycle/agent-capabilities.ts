import { join } from 'node:path';
import { runtimeAgentCapabilitiesSchema } from '@puddle/shared';
import { readReleaseText } from '../../host/releases/files.js';
import { resolveInstalledRuntimeRelease } from './release.js';

/**
 * Whether the selected runtime release passes a session's model and effort to
 * the agent (chat mode C28). Read from that release's own metadata, the way
 * huddles read theirs, because a restart launches the selected release, not the
 * live owner. Fails closed: no selector, no file, unreadable or mismatched
 * metadata all read as unsupported, and nothing is stored.
 */
export function selectedReleaseLaunchOptions(home: string): boolean {
  try {
    const selected = resolveInstalledRuntimeRelease(home);
    const capabilities = runtimeAgentCapabilitiesSchema.parse(
      JSON.parse(
        readReleaseText(join(selected.releasePath, 'RUNTIME_AGENT_CAPABILITIES.json'), 32 * 1024),
      ),
    );
    return (
      capabilities.version === selected.build &&
      capabilities.protocol.major === selected.protocol.major &&
      capabilities.protocol.minor === selected.protocol.minor &&
      capabilities.launchOptions === 1
    );
  } catch {
    return false;
  }
}
