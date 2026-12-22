import { z } from 'zod';
import { RUNTIME_PROTOCOL_VERSION } from './protocol.js';
import {
  HUDDLE_RUNTIME_CAPABILITIES,
  huddleRuntimeCapabilitiesSchema,
} from './huddle/capabilities.js';

/** Separate passive file: historical HOST_CAPABILITIES readers retain their closed schema. */
export const runtimeReleaseCapabilitiesSchema = z.strictObject({
  format: z.literal(1),
  version: z.string().min(1).max(128),
  protocol: z.strictObject({
    major: z.number().int().nonnegative().safe(),
    minor: z.number().int().nonnegative().safe(),
  }),
  roles: z.strictObject({ huddle: huddleRuntimeCapabilitiesSchema.optional() }),
});
export type RuntimeReleaseCapabilities = z.infer<typeof runtimeReleaseCapabilitiesSchema>;
/**
 * Agent-role metadata in its own passive file, `RUNTIME_AGENT_CAPABILITIES.json`
 * (chat mode C28). `RUNTIME_CAPABILITIES.json` keeps its closed schema, because an
 * older daemon that selects a newer runtime release must still read it. This
 * schema is open: a later field never makes the file unreadable here. A daemon
 * stores a session's model and effort only when the selected release honours
 * them for that agent (`launchOptions: 1`, and `launchOptionAgents` below),
 * since an older owner drops them without an error.
 * `freshRefs: 1` (K22): the owner launches an interactive agent with its
 * `initial_ref` as the native id even when it is not the placement id, so a
 * placement whose chat cannot resume may start a new conversation. An older
 * owner would launch with the placement id, which the agent refuses as taken.
 * `accountEnv: 1` (K22 review): the owner gives an agent its adapter's current
 * account environment and takes out the adapter's `unsetEnv`. An older owner
 * would launch Gemini CLI with the keychain entry every account shares and with
 * any key it inherited, so an agent that takes variables out needs it.
 * `providers` (K23): the adapter ids this release's owner can launch. An agent
 * added after releases began to list them (Antigravity) needs a release that
 * names it, because an older owner has no such adapter and would fail after
 * the launch intent was written. Absent on releases from before K23.
 * `peerHelper` (peer agents X9): the number of the peer helper, `puddle-peer.mjs`,
 * that this release's owner pins into every agent runtime. A running owner keeps
 * the helper it pinned, so a daemon meets older helpers. Absent on releases from
 * before X9, which pin none.
 * `launchOptionAgents` (peer agents X3): the adapter ids whose model and effort
 * this release's owner passes to the agent, the adapters with a catalogue in
 * that build. A daemon stores a choice only for an agent the selected release
 * names. A release without the field but with `launchOptions: 1` counts as
 * `LEGACY_LAUNCH_OPTION_AGENTS`, the agents with a catalogue when that flag
 * shipped, so an older owner never drops a choice for a later catalogue.
 * `promptAnswerKeepsTurn: 1` (peer agents X29): this release's owner types an
 * approval through `answer-prompt` without ending the exact ask that waits on
 * the dialog, so the turn's own reply settles it. An older owner reads every
 * prompt answer as human input and ends the ask. Absent on releases from
 * before X29.
 */
export const runtimeAgentCapabilitiesSchema = z.object({
  format: z.literal(1),
  version: z.string().min(1).max(128),
  protocol: z.strictObject({
    major: z.number().int().nonnegative().safe(),
    minor: z.number().int().nonnegative().safe(),
  }),
  launchOptions: z.literal(1).optional(),
  freshRefs: z.literal(1).optional(),
  accountEnv: z.literal(1).optional(),
  providers: z.array(z.string().min(1).max(64)).max(64).optional(),
  peerHelper: z.number().int().min(1).max(999_999).optional(),
  launchOptionAgents: z.array(z.string().min(1).max(64)).max(64).optional(),
  promptAnswerKeepsTurn: z.literal(1).optional(),
});
export type RuntimeAgentCapabilities = z.infer<typeof runtimeAgentCapabilitiesSchema>;

/**
 * The peer helper number this build pins (peer agents X9). It equals `const
 * HELPER` in `puddle-peer.mjs` and the `Puddle-Peer-Helper` header the helper
 * sends. Every change to the helper's verbs, options or request shapes bumps it.
 */
export const PEER_HELPER_VERSION = 2;

/**
 * Whether this build's owner keeps an exact ask open across the owner's
 * approval through `answer-prompt` (peer agents X29). The owner acts on it and
 * the release metadata declares it, so the two cannot differ.
 */
export const PROMPT_ANSWER_KEEPS_TURN = 1;

/** The agents a release with `launchOptions: 1` and no `launchOptionAgents` honours (X3). */
export const LEGACY_LAUNCH_OPTION_AGENTS: readonly string[] = ['claude-code', 'antigravity'];

/**
 * Whether a release's agent metadata says its owner passes `agent` a model and
 * effort (peer agents X3): its `launchOptionAgents` names the agent, or, on a
 * release from before that list, `launchOptions: 1` and a legacy agent.
 */
export function releaseHonoursLaunchOptions(
  capabilities: RuntimeAgentCapabilities,
  agent: string,
): boolean {
  if (capabilities.launchOptionAgents !== undefined)
    return capabilities.launchOptionAgents.includes(agent);
  return capabilities.launchOptions === 1 && LEGACY_LAUNCH_OPTION_AGENTS.includes(agent);
}

/**
 * This build's agent metadata. `providers` lists every adapter its owner
 * registers (K23) and `launchOptionAgents` those with a catalogue (X3). The
 * daemon reads both from its adapters, which this package cannot see.
 */
export function runtimeAgentCapabilities(
  version: string,
  providers?: readonly string[],
  launchOptionAgents?: readonly string[],
): RuntimeAgentCapabilities {
  return runtimeAgentCapabilitiesSchema.parse({
    format: 1,
    version,
    protocol: RUNTIME_PROTOCOL_VERSION,
    launchOptions: 1,
    freshRefs: 1,
    accountEnv: 1,
    ...(providers === undefined ? {} : { providers: [...providers] }),
    peerHelper: PEER_HELPER_VERSION,
    ...(launchOptionAgents === undefined ? {} : { launchOptionAgents: [...launchOptionAgents] }),
    promptAnswerKeepsTurn: PROMPT_ANSWER_KEEPS_TURN,
  });
}

export function runtimeReleaseCapabilities(version: string): RuntimeReleaseCapabilities {
  return runtimeReleaseCapabilitiesSchema.parse({
    format: 1,
    version,
    protocol: RUNTIME_PROTOCOL_VERSION,
    roles: { huddle: HUDDLE_RUNTIME_CAPABILITIES },
  });
}
