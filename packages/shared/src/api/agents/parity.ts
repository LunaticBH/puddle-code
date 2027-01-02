import { z } from 'zod';
import { isoTimestamp, rowId } from '../common.js';
import {
  sharedConfigCategorySchema,
  sharedConfigItemStateSchema,
  sharedConfigSha256Schema,
  type SharedConfigCategory,
} from './shared-config.js';

/**
 * Profile parity (SPEC §5, "Profile parity"; fork protocol 54): how the accounts
 * of one (profile, agent) compare. Every object is strict and carries names,
 * states, percentages and digests only, never a file's content, a server's
 * configuration or a command line.
 */

/** Query of GET /api/profiles/:id/parity and POST .../parity/connectors. */
export const profileParityQuerySchema = z.object({ agent: z.string().min(1).max(64) });
export type ProfileParityQuery = z.infer<typeof profileParityQuerySchema>;

/**
 * How the live login check went. `checked`: `logged_in` holds its answer.
 * `not_installed`: the agent's binary is missing, so nothing ran.
 * `retention_unconfirmed`: the transcript retention floor could not be
 * confirmed, so no agent process was started for the account. `unsupported`:
 * the agent has no login check. `failed`: the check threw.
 */
export const parityLoginCheckSchema = z.enum([
  'checked',
  'not_installed',
  'retention_unconfirmed',
  'unsupported',
  'failed',
]);
export type ParityLoginCheck = z.infer<typeof parityLoginCheckSchema>;

/** One window of the agent's own usage probe (`claude -p /usage`), reset as its own prose. */
export const parityUsageWindowSchema = z.strictObject({
  key: z.string(),
  label: z.string(),
  used_percentage: z.number(),
  resets: z.string().nullable(),
});

/** One window of the agent's last live report (the status line), reset as an ISO time. */
export const parityLiveWindowSchema = z.strictObject({
  key: z.string(),
  used_percentage: z.number(),
  resets_at: isoTimestamp.nullable(),
});

/**
 * Usage of one account. `windows` is the probe's answer (null when it did not
 * run or answered nothing) and `captured_at` when the probe ran, which can be
 * up to five minutes ago since its answers are cached. `live_report` is the
 * last live report, null when absent, stale or past a reset. The remaining
 * capacity and its source are what continue target selection would read: the
 * smallest `100 - used_percentage` across both sources, null when the account
 * is not verifiably logged in or no window is known.
 */
export const parityUsageSchema = z.strictObject({
  windows: z.array(parityUsageWindowSchema).nullable(),
  captured_at: isoTimestamp.nullable(),
  live_report: z
    .strictObject({ captured_at: isoTimestamp, windows: z.array(parityLiveWindowSchema) })
    .nullable(),
  remaining_percentage: z.number().nullable(),
  source: z.enum(['live_report', 'usage', 'both']).nullable(),
});
export type ParityUsage = z.infer<typeof parityUsageSchema>;

/** One shared config item of one account, with the digests an owner action can send back. */
export const parityConfigItemSchema = z.strictObject({
  name: z.string(),
  state: sharedConfigItemStateSchema,
  account_sha256: sharedConfigSha256Schema.nullable().optional(),
  shared_sha256: sharedConfigSha256Schema.nullable().optional(),
});
export type ParityConfigItem = z.infer<typeof parityConfigItemSchema>;

/** One category. `checked` is false when the agent does not compare it yet, or shared config is off. */
export const parityConfigCategorySchema = z.strictObject({
  checked: z.boolean(),
  items: z.array(parityConfigItemSchema),
});
export type ParityConfigCategory = z.infer<typeof parityConfigCategorySchema>;

const categoryShape = Object.fromEntries(
  sharedConfigCategorySchema.options.map((category) => [category, parityConfigCategorySchema]),
) as Record<SharedConfigCategory, typeof parityConfigCategorySchema>;

/**
 * Shared config of one account. `shared_config` is the profile setting. Every
 * category is present, so a category a later package compares needs no wire
 * change. `error` names why the comparison failed, with no items then:
 * `foreign_config_dir` (a directory Puddle does not own), `corrupt_ledger` or
 * `failed`.
 */
export const parityConfigSchema = z.strictObject({
  shared_config: z.boolean(),
  error: z.enum(['foreign_config_dir', 'corrupt_ledger', 'failed']).nullable(),
  categories: z.strictObject(categoryShape),
});
export type ParityConfig = z.infer<typeof parityConfigSchema>;

/** A connector's name as the agent lists it, such as `claude.ai Gmail`. */
export const connectorNameSchema = z.string().min(1).max(200);

/**
 * Connectors of one account. `not_checked` until requested. `checked`: the
 * agent listed `names`. `not_listed`: the agent answered but listed none,
 * which may mean it does not show them, so check in the agent's own app.
 * `logged_out`, `not_installed`, `retention_unconfirmed`, `unsupported` and
 * `failed` say why nothing was listed. `missing` holds the names another
 * checked account has and this one lacks.
 */
export const parityConnectorsSchema = z.strictObject({
  state: z.enum([
    'not_checked',
    'checked',
    'not_listed',
    'logged_out',
    'not_installed',
    'retention_unconfirmed',
    'unsupported',
    'failed',
  ]),
  names: z.array(connectorNameSchema),
  missing: z.array(connectorNameSchema),
});
export type ParityConnectors = z.infer<typeof parityConnectorsSchema>;

export const parityAccountSchema = z.strictObject({
  account_id: rowId,
  label: z.string(),
  /** The live check's answer, null unless `login_check` is `checked`. */
  logged_in: z.boolean().nullable(),
  login_check: parityLoginCheckSchema,
  /** The account's effective transcript retention in days, null when unreadable. */
  retention_days: z.number().nullable(),
  usage: parityUsageSchema,
  config: parityConfigSchema,
  connectors: parityConnectorsSchema,
});
export type ParityAccount = z.infer<typeof parityAccountSchema>;

/**
 * Reply of GET /api/profiles/:id/parity?agent=<id>: one entry per account of
 * that agent in the profile, in account order. `connectors_url` is where the
 * agent's connectors are managed, null when the agent has none.
 */
export const profileParitySchema = z.strictObject({
  agent_type: z.string(),
  connectors_url: z.string().nullable(),
  accounts: z.array(parityAccountSchema),
});
export type ProfileParity = z.infer<typeof profileParitySchema>;

/** Reply of POST /api/profiles/:id/parity/connectors?agent=<id>. */
export const connectorsCheckResponseSchema = z.strictObject({
  agent_type: z.string(),
  connectors_url: z.string().nullable(),
  accounts: z.array(z.strictObject({ account_id: rowId, connectors: parityConnectorsSchema })),
});
export type ConnectorsCheckResponse = z.infer<typeof connectorsCheckResponseSchema>;
