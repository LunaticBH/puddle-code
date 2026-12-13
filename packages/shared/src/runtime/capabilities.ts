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
 * stores a session's model and effort only when the selected release declares
 * `launchOptions: 1`, since an older owner drops them without an error.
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
});
export type RuntimeAgentCapabilities = z.infer<typeof runtimeAgentCapabilitiesSchema>;
export function runtimeAgentCapabilities(
  version: string,
  providers?: readonly string[],
): RuntimeAgentCapabilities {
  return runtimeAgentCapabilitiesSchema.parse({
    format: 1,
    version,
    protocol: RUNTIME_PROTOCOL_VERSION,
    launchOptions: 1,
    freshRefs: 1,
    accountEnv: 1,
    ...(providers === undefined ? {} : { providers: [...providers] }),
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
