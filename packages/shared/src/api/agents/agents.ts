import { z } from 'zod';
import { agentLaunchOptionsSchema } from './launch-options.js';

/**
 * GET /api/agents: the daemon's registered agent adapters, with the
 * capabilities the UI needs for gating (e.g. hiding skip toggles for
 * adapters that cannot skip permission prompts).
 */
export const agentTypeSchema = z.object({
  id: z.string(),
  display_name: z.string(),
  capabilities: z.object({
    resume: z.boolean(),
    skip_permissions: z.boolean(),
  }),
  /**
   * The executable the adapter spawns, e.g. 'claude'. Optional: older daemons
   * omit it. Sent so the UI can name it when it is missing without hard-coding
   * agent ids in the web package.
   */
  binary: z.string().optional(),
  /**
   * Whether that executable currently resolves on the daemon's PATH. False
   * means every account of this agent can only fail: adding one, logging in,
   * and starting a session are all rejected with `agent_not_installed`.
   * Optional: older daemons omit it, and the UI then assumes available.
   */
  available: z.boolean().optional(),
  /**
   * The model and effort catalogue for the pickers (fork 63). Absent: this agent
   * takes no stored model or effort, or the daemon is older.
   */
  launch_options: agentLaunchOptionsSchema.optional(),
  /**
   * Present when an account of this agent can be made by copying an existing
   * config directory in (fork 84, K22), with the folder the agent usually uses
   * as the add dialog's example. Absent on a fork 84 host: the agent imports
   * nothing. Older hosts omit it for every agent.
   */
  account_import: z
    .object({
      example: z
        .string()
        .min(1)
        .max(200)
        .regex(/^\P{Cc}+$/u)
        .optional(),
    })
    .optional(),
  /**
   * Present when the agent keeps one sign-in for the whole computer user, so
   * the host holds at most one account of it across every profile (fork 85,
   * K23). `note` is the adapter's own sentence, which the add dialog shows
   * before an account is named. A second account is refused with 409
   * `single_account` either way. Older hosts omit it.
   */
  single_account: z
    .object({
      note: z
        .string()
        .min(1)
        .max(400)
        .regex(/^\P{Cc}+$/u),
    })
    .optional(),
  /**
   * Present when the host checks a resume or account switch of this agent
   * that would turn skip-permissions off, and may refuse it because the agent
   * keeps running a conversation with the permissions it saved (fork 86, K25
   * review). Whether it refuses depends on the installed version, so the
   * migration preflight says for one switch (`skip_downgrade_refused`).
   * Older hosts omit it.
   */
  skip_downgrade_check: z.literal(true).optional(),
  /**
   * The adapter can seed a project that continues an archived chat
   * (continue preflight minor, fork 95). Older hosts omit it.
   */
  history_continue: z.literal(true).optional(),
});
export type AgentType = z.infer<typeof agentTypeSchema>;
