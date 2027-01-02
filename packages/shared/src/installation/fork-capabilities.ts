import { z } from 'zod';

const counter = z
  .number()
  .int()
  .nonnegative()
  .max(2 ** 31 - 1);

/**
 * `FORK_CAPABILITIES.json`, beside `HOST_CAPABILITIES.json` in a host archive
 * (SPEC §3, "Two migration tracks"; docs/roadmap/upstream-merge.md 1.6). Older
 * peers parse `HOST_CAPABILITIES.json` with a strict schema, so the pair of
 * database ceilings lives in its own passive file. `upstream` is the release's
 * highest upstream migration (`user_version`), `fork` its highest fork
 * migration (`application_id`). A release without this file is a pre-merge
 * fork build or an official build.
 *
 * The optional `protocol` states the release's fork protocol counter
 * (docs/roadmap/fork-protocol-counter.md D4). The outer object and `protocol`
 * drop unknown keys, so a later field is additive and never blocks an update,
 * and a breaking change needs `format: 2`. `database` stays strict, because an
 * unknown field there would mean a third migration track.
 */
export const forkReleaseCapabilitiesSchema = z.object({
  format: z.literal(1),
  /** The release it belongs to, equal to `HOST_CAPABILITIES.json`'s `version`. */
  version: z.string().min(1).max(128),
  database: z.object({ upstream: counter, fork: counter }).strict(),
  protocol: z.object({ fork: counter }).optional(),
});
export type ForkReleaseCapabilities = z.infer<typeof forkReleaseCapabilitiesSchema>;
