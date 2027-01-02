import { z } from 'zod';

/** App version plus the protocol handshake (SPEC §6; bump rules in PROTOCOL.md). */
export const versionResponseSchema = z.object({
  version: z.string(),
  /** Added by the host connector; absent on direct daemon responses and older connectors. */
  remote_notifications: z.boolean().optional(),
  remote_notification_previews: z.boolean().optional(),
  remote_image_uploads: z.boolean().optional(),
  remote_project_catalogue: z.boolean().optional(),
  /** Exact admitted device has a current host-approved maintenance grant (application 26). */
  remote_host_updates: z.boolean().optional(),
  protocol: z.object({
    major: z.number().int().nonnegative(),
    minor: z.number().int().nonnegative(),
    /**
     * The fork protocol counter (fork 121, docs/roadmap/fork-protocol-counter.md). Absent from
     * official daemons and older fork builds, which readPeerVersion reads by release version.
     */
    fork: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  }),
});
export type VersionResponse = z.infer<typeof versionResponseSchema>;
