import { Hono } from 'hono';
import type { AgentType } from '@puddle/shared';
import { isBinaryAvailable } from '../../agents/binary.js';
import type { AdapterRegistry } from '../../agents/registry.js';

/**
 * Registered agent adapters — the UI's add-account choices (SPEC §11), each
 * carrying whether its CLI is actually installed so the UI can explain an
 * unavailable agent up front rather than after a failed click (SPEC §5).
 */
export function agentRoutes(deps: { adapters: AdapterRegistry }): Hono {
  return new Hono().get('/', (c) =>
    c.json<AgentType[]>(
      deps.adapters.list().map((adapter) => ({
        id: adapter.id,
        display_name: adapter.displayName,
        capabilities: {
          resume: adapter.capabilities.resume,
          skip_permissions: adapter.capabilities.skipPermissions,
        },
        binary: adapter.binary,
        available: isBinaryAvailable(adapter),
        // The pickers' catalogue (fork 63). Settings, not conversation content.
        ...(adapter.launchOptions ? { launch_options: adapter.launchOptions } : {}),
        // Only an agent that imports offers an existing folder, with its own example (fork 84).
        ...(adapter.importConfigDir
          ? {
              account_import:
                adapter.importExample === undefined ? {} : { example: adapter.importExample },
            }
          : {}),
        // One sign-in for the computer user, said before an account is named (fork 85, K23).
        ...(adapter.singleAccountPerHost
          ? { single_account: { note: adapter.singleAccountPerHost.note } }
          : {}),
        // The host may refuse a resume or switch that turns skip-permissions off (fork 86).
        ...(adapter.promptsRestoreRefusal ? { skip_downgrade_check: true as const } : {}),
        // fork 95: the adapter can seed a continued chat project. Listing never calls the hook.
        ...(typeof adapter.continueSeed === 'function' ? { history_continue: true as const } : {}),
      })),
    ),
  );
}
