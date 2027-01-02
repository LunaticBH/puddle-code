import type { MigrationPreflight, MigrationPreflightProcess } from '@puddle/shared';
import {
  migrationPreflightSupported,
  type Protocol,
} from '../../../../lib/transport/protocol-support';

/**
 * How the dialog treats the host, from its version query. `checking` and `unknown` send
 * nothing: a failed version read is not an older host, since the switch would then skip a
 * review the host may offer. `legacy` keeps the flow from before fork 52.
 */
export type MigrationHost = 'checking' | 'unknown' | 'legacy' | 'preflight';

export function migrationHost(version: {
  data: { protocol?: Protocol } | undefined;
  isError: boolean;
}): MigrationHost {
  if (version.data) {
    return migrationPreflightSupported(version.data.protocol) ? 'preflight' : 'legacy';
  }
  return version.isError ? 'unknown' : 'checking';
}

/** What the migration dialog shows from a preflight (SPEC §5, fork protocol 52). */
export interface PreflightReview {
  /** A turn is in progress, so switching interrupts it and any subagents. */
  busy: boolean;
  /** Processes the switch would end. */
  stopping: MigrationPreflightProcess[];
  /** Configured MCP servers, which the agent starts again on the other account. */
  restarting: MigrationPreflightProcess[];
  /** Entries past the list bound. Their kind is unknown, so they count as stopping. */
  omitted: number;
  /** Why processes could not be listed, as dialog copy, or null when they were. */
  unchecked: string | null;
  /** Anything to weigh before switching: the dialog then offers Switch anyway and Wait. */
  warns: boolean;
}

const unchecked: Record<NonNullable<MigrationPreflight['reason']>, string> = {
  unsupported_platform:
    'Background processes cannot be checked on this host. Any that are running stop when the session switches.',
  runtime_unavailable:
    'The session’s runtime could not be inspected, so background processes were not checked.',
  inspection_failed: 'Background processes could not be listed, so they were not checked.',
};

export function preflightReview(preflight: MigrationPreflight): PreflightReview {
  const processes = preflight.processes ?? [];
  const stopping = processes.filter((entry) => entry.kind === 'process');
  const restarting = processes.filter((entry) => entry.kind === 'mcp');
  const reason = preflight.reason ? unchecked[preflight.reason] : null;
  return {
    busy: preflight.busy,
    stopping,
    restarting,
    omitted: preflight.omitted,
    unchecked: reason,
    warns: preflight.busy || stopping.length > 0 || preflight.omitted > 0 || reason !== null,
  };
}

/** How long a process has run, coarsely, or null when `ps` gave no age. */
export function preflightElapsed(seconds: number | null): string | null {
  if (seconds === null) return null;
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h`;
  return `${Math.floor(seconds / 86400)} d`;
}

/** The terminal a process runs under, named as the runtime dialog names it. */
export function preflightTerminalLabel(term: string): string {
  return term === 'agent' ? 'Agent terminal' : `Shell ${term.replace('shell-', '')}`;
}
