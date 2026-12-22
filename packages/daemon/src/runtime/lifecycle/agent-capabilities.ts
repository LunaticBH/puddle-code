import { join } from 'node:path';
import {
  releaseHonoursLaunchOptions,
  runtimeAgentCapabilitiesSchema,
  type RuntimeAgentCapabilities,
} from '@puddle/shared';
import type { RuntimeBinding } from '../../db/stores/runtimes.js';
import { readReleaseText } from '../../host/releases/files.js';
import { resolveInstalledRuntimeRelease } from './release.js';

type SelectedRelease = ReturnType<typeof resolveInstalledRuntimeRelease>;
type ReleaseIdentity = Pick<SelectedRelease, 'releasePath' | 'build' | 'protocol'>;

/**
 * A runtime release's agent-role metadata, read from that release's own
 * passive file the way huddles read theirs, because a launch starts the
 * selected release, not a live owner. Null when the file is missing,
 * unreadable or names another build or protocol.
 */
function releaseAgentCapabilities(selected: ReleaseIdentity): RuntimeAgentCapabilities | null {
  try {
    const capabilities = runtimeAgentCapabilitiesSchema.parse(
      JSON.parse(
        readReleaseText(join(selected.releasePath, 'RUNTIME_AGENT_CAPABILITIES.json'), 32 * 1024),
      ),
    );
    return capabilities.version === selected.build &&
      capabilities.protocol.major === selected.protocol.major &&
      capabilities.protocol.minor === selected.protocol.minor
      ? capabilities
      : null;
  } catch {
    return null;
  }
}

function selected(home: string): SelectedRelease | null {
  try {
    return resolveInstalledRuntimeRelease(home);
  } catch {
    return null;
  }
}

/**
 * Whether the selected runtime release passes a model and effort to `agent`
 * (chat mode C28, per agent since peer agents X3): its `launchOptionAgents`
 * names the agent, or a release from before that list declares
 * `launchOptions: 1` and the agent is Claude Code or Antigravity. Fails
 * closed: no selector, no file, unreadable or mismatched metadata all read as
 * unsupported, and nothing is stored.
 */
export function selectedReleaseLaunchOptions(home: string, agent: string): boolean {
  const release = selected(home);
  return release !== null && releaseLaunchOptions(release, agent);
}

/**
 * Whether `release` passes a model and effort to `agent`, by the same rule as
 * `selectedReleaseLaunchOptions` (X3 review: the launcher checks the release it
 * pins). Fails closed like the above.
 */
export function releaseLaunchOptions(release: SelectedRelease, agent: string): boolean {
  const capabilities = releaseAgentCapabilities(release);
  return capabilities !== null && releaseHonoursLaunchOptions(capabilities, agent);
}

/**
 * Whether `release` launches an interactive agent with a new native id in
 * place of a chat that cannot resume (K22). Fails closed like the above.
 */
export function releaseFreshRefs(release: SelectedRelease): boolean {
  return releaseAgentCapabilities(release)?.freshRefs === 1;
}

/** `releaseFreshRefs` for the selected release, or false without one. */
export function selectedReleaseFreshRefs(home: string): boolean {
  const release = selected(home);
  return release !== null && releaseFreshRefs(release);
}

/**
 * Whether `release` sets an agent's account environment and takes out its
 * adapter's `unsetEnv` (K22 review). Fails closed like the above.
 */
export function releaseAccountEnv(release: SelectedRelease): boolean {
  return releaseAgentCapabilities(release)?.accountEnv === 1;
}

/** `releaseAccountEnv` for the selected release, or false without one. */
export function selectedReleaseAccountEnv(home: string): boolean {
  const release = selected(home);
  return release !== null && releaseAccountEnv(release);
}

/**
 * Whether `release` can launch the agent `provider` (K23): its metadata lists
 * that adapter id. A release from before K23 lists none. Fails closed like the
 * above.
 */
export function releaseListsProvider(release: SelectedRelease, provider: string): boolean {
  return releaseAgentCapabilities(release)?.providers?.includes(provider) === true;
}

/**
 * Whether a live owner keeps an exact ask open across the owner's approval
 * through `answer-prompt` (peer agents X29), read from the release its binding
 * pinned, not the selected one, since a running owner keeps its release. Fails
 * closed like the above: an owner whose metadata does not declare
 * `promptAnswerKeepsTurn: 1` reads a prompt answer as human input and ends the
 * ask.
 */
export function runtimePromptAnswerKeepsTurn(
  binding: Pick<RuntimeBinding, 'release_path' | 'build' | 'protocol_major' | 'protocol_minor'>,
): boolean {
  return (
    releaseAgentCapabilities({
      releasePath: binding.release_path,
      build: binding.build,
      protocol: { major: binding.protocol_major, minor: binding.protocol_minor },
    })?.promptAnswerKeepsTurn === 1
  );
}

/** `releaseListsProvider` for the selected release, or false without one. */
export function selectedReleaseListsProvider(home: string, provider: string): boolean {
  const release = selected(home);
  return release !== null && releaseListsProvider(release, provider);
}
