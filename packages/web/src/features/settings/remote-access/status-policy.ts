/**
 * How Settings → Remote & Sync reads the host's remote status (roadmap responsiveness L5).
 * Each read runs the connector on the host, over SSH for a remote host, so the section polls
 * every 30 seconds. It polls every 5 seconds only while a pairing invitation is shown, when a
 * browser is expected to appear for approval. It never polls during an explicit operation.
 */
export const REMOTE_STATUS_POLL_MS = 30_000;
export const REMOTE_STATUS_PAIRING_POLL_MS = 5_000;

/** The last status stays in this window's cache, shown at once when the section opens again. */
export const REMOTE_STATUS_KEEP_MS = 30 * 60_000;

export function remoteStatusInterval(state: { busy: boolean; pairing: boolean }): number | false {
  if (state.busy) return false;
  return state.pairing ? REMOTE_STATUS_PAIRING_POLL_MS : REMOTE_STATUS_POLL_MS;
}

/**
 * Whether the host actions are unavailable. Only an explicit operation, or having no status
 * at all, disables them: a failed background poll leaves the last status and its controls as
 * they were, and the host checks every action again when it runs.
 */
export function remoteControlsDisabled(state: {
  busy: boolean;
  hasStatus: boolean;
  failed: boolean;
}): boolean {
  return state.busy || (state.failed && !state.hasStatus);
}

/**
 * Whether the status shown is a kept one being read again: read before this opening of the
 * section, or longer than a poll ago (after a failed poll). The section then says so beside the
 * label, without relabelling or disabling anything. An ordinary poll of a status read in this
 * opening is not marked, and with no status at all the label already says it is checking.
 */
export function remoteStatusRechecking(state: {
  fetching: boolean;
  hasStatus: boolean;
  updatedAt: number;
  openedAt: number;
  now: number;
}): boolean {
  if (!state.fetching || !state.hasStatus) return false;
  return state.updatedAt < state.openedAt || state.now - state.updatedAt > REMOTE_STATUS_POLL_MS;
}
