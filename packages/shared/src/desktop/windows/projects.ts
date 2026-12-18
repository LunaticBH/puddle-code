import { z } from 'zod';
import { profileId, projectId } from '../../api/common.js';
import { desktopWindowRouteSchema } from './identity.js';
import type { DesktopPaneDetach } from './transfers.js';

export const desktopProjectFocusSchema = z.object({ profileId, projectId });
export type DesktopProjectFocus = z.infer<typeof desktopProjectFocusSchema>;
/**
 * A chat reveal's cursor carried to the window that handles a project route
 * (memory and history M10d). Its bound is the web's `readChatReveal` bound, so
 * any reveal the renderer accepts is one main accepts.
 */
export const desktopProjectRevealSchema = z.object({ cursor: z.string().min(1).max(1024) });
export type DesktopProjectReveal = z.infer<typeof desktopProjectRevealSchema>;
export const desktopProjectRouteSchema = z.object({
  profileId,
  route: desktopWindowRouteSchema,
  /** A one-shot chat reveal, never persisted. `navigate-project` carries it too. */
  reveal: desktopProjectRevealSchema.optional(),
});
export type DesktopProjectRoute = z.infer<typeof desktopProjectRouteSchema>;
export const desktopProjectCommandSchema = z.discriminatedUnion('kind', [
  desktopProjectFocusSchema.extend({ kind: z.literal('open-project') }),
  desktopProjectRouteSchema.extend({ kind: z.literal('navigate-project') }),
]);
export type DesktopProjectCommand = z.infer<typeof desktopProjectCommandSchema>;
export interface DesktopWindowProjectsBridge {
  prepare(request: DesktopPaneDetach): Promise<void>;
  /** Focus/reopen an owner, or delegate opening from a detached window to its host. */
  focus(request: DesktopProjectFocus): Promise<boolean>;
  /** True when main handled navigation, including a returned workspace handoff. */
  route(request: DesktopProjectRoute): Promise<boolean>;
}
