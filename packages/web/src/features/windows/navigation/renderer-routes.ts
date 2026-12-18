import type { DesktopWindowIdentity } from '@puddle/shared';

/**
 * Routes that live in this renderer alone (memory and history M7 and M10b):
 * the Claude app archive and a read-only past conversation. A desktop shell's
 * route schema does not know them, so the project router never sends one to
 * the bridge. Pushed in any window, one opens in that window. A reload, or a
 * history entry from before one, keeps it in the host window and returns a
 * project or pane window to its project quietly. A restarted window opens
 * the dashboard: carrying these routes across a restart would need a new
 * persistence format, which neither adds.
 */
export const ARCHIVE_ROUTE = /^\/archive(?:\/[0-9a-f-]{36})?$/;

/**
 * A past conversation by its agent and ref. The bounds are the shared link
 * grammar's (`HISTORY_LINK_AGENT_PATTERN`, `HISTORY_LINK_REF_CHARS`).
 */
export const CONVERSATION_ROUTE =
  /^\/conversation\/[a-z0-9][a-z0-9-]{0,63}\/[A-Za-z0-9._-]{1,128}$/;

export function rendererOnlyRoute(path: string): boolean {
  return ARCHIVE_ROUTE.test(path) || CONVERSATION_ROUTE.test(path);
}

/** How many renderer-only route keys one renderer remembers as pushed here. */
export const APPROVED_ROUTES_LIMIT = 32;

/**
 * The renderer-only routes pushed in this renderer, so Back and Forward to
 * them render without asking anything. Bounded: the oldest key goes first,
 * and adding a held key makes it the newest.
 */
export class ApprovedRoutes {
  private readonly keys = new Set<string>();

  add(key: string): void {
    this.keys.delete(key);
    this.keys.add(key);
    while (this.keys.size > APPROVED_ROUTES_LIMIT) {
      const oldest = this.keys.values().next().value;
      if (oldest === undefined) break;
      this.keys.delete(oldest);
    }
  }

  has(key: string): boolean {
    return this.keys.has(key);
  }

  get size(): number {
    return this.keys.size;
  }
}

/**
 * Where a project or pane window showing a renderer-only route returns before
 * it shows the owner a session: its own project. Null for the host window, a
 * browser tab, or a path that is not renderer-only.
 */
export function projectReturnRoute(
  identity: DesktopWindowIdentity | null | undefined,
  path: string,
): string | null {
  if (!identity || identity.kind === 'host' || !rendererOnlyRoute(path)) return null;
  return `/project/${identity.projectId}`;
}
