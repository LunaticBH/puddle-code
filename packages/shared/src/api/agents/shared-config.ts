import { z } from 'zod';
import { rowId } from '../common.js';

/**
 * Shared profile config (SPEC §5, "Shared profile config"; protocol 28.39).
 * Every reply carries names and states only, never file content, so the
 * objects are strict: a field that could hold a value fails to parse.
 */

/** Kinds of shared agent config. Complete from the first version so later kinds need no wire change. */
export const sharedConfigCategorySchema = z.enum([
  'claude_md',
  'skills',
  'agents',
  'output_styles',
  'settings',
  'mcp_servers',
  'memory',
]);
export type SharedConfigCategory = z.infer<typeof sharedConfigCategorySchema>;

/**
 * How one shared item compares with an account's copy. `in_sync`: the account
 * holds the shared version. `missing`: the account lacks the current shared
 * version (an apply writes it). `local_change`: the account copy was changed
 * there, so upkeep leaves it alone. `extra`: the account holds an item the
 * shared folder no longer has. `conflict`: something Puddle will not touch
 * sits in the way, such as a symlink. `not_checked`: not compared.
 */
export const sharedConfigItemStateSchema = z.enum([
  'in_sync',
  'missing',
  'local_change',
  'extra',
  'conflict',
  'not_checked',
]);
export type SharedConfigItemState = z.infer<typeof sharedConfigItemStateSchema>;

/** One item of one account. `changed` is true when this pass wrote it. */
export const sharedConfigItemSchema = z.strictObject({
  category: sharedConfigCategorySchema,
  name: z.string(),
  state: sharedConfigItemStateSchema,
  changed: z.boolean(),
});
export type SharedConfigItem = z.infer<typeof sharedConfigItemSchema>;

/** One account's result. `error` is set, with no items, when that account could not be applied. */
export const sharedConfigAccountReportSchema = z.strictObject({
  account_id: rowId,
  agent_type: z.string(),
  items: z.array(sharedConfigItemSchema),
  error: z.string().nullable(),
});
export type SharedConfigAccountReport = z.infer<typeof sharedConfigAccountReportSchema>;

/**
 * Reply of POST /api/profiles/:id/shared-config/apply, /adopt and /reset: one
 * entry per account whose agent has shared config. Reset lists only the
 * account it changed.
 */
export const sharedConfigApplyResponseSchema = z.strictObject({
  accounts: z.array(sharedConfigAccountReportSchema),
});
export type SharedConfigApplyResponse = z.infer<typeof sharedConfigApplyResponseSchema>;

/**
 * Body of /adopt ("Make this the shared version") and /reset ("Use shared"):
 * one item of one account of the profile, named as a report names it.
 */
export const sharedConfigItemRequestSchema = z.object({
  account_id: rowId,
  category: sharedConfigCategorySchema,
  name: z.string().min(1).max(255),
});
export type SharedConfigItemRequest = z.infer<typeof sharedConfigItemRequestSchema>;
