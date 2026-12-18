import {
  HISTORY_ARCHIVE_FEATURE,
  HISTORY_IMPORT_FEATURE,
  HISTORY_LINKS_FEATURE,
  HISTORY_SEARCH_FEATURE,
  supportsApplicationFeature,
} from '@puddle/shared';

type Protocol = { major: number; minor: number } | null | undefined;

/**
 * Whether this window shows the Claude app archive (application 28.78). The
 * routes are local and SSH only: a remote lease is refused them, so a remote
 * transport never shows the views (memory and history section 8).
 */
export function archiveOffered(protocol: Protocol, remote: boolean): boolean {
  return !remote && supportsApplicationFeature(protocol, HISTORY_ARCHIVE_FEATURE);
}

/** Whether this window offers importing a Claude app export (application 28.77). */
export function importOffered(protocol: Protocol, remote: boolean): boolean {
  return !remote && supportsApplicationFeature(protocol, HISTORY_IMPORT_FEATURE);
}

/**
 * Whether this window opens a past conversation by its agent and ref
 * (application 28.80, memory and history M10b). Local and SSH only, as the
 * archive is.
 */
export function linksOffered(protocol: Protocol, remote: boolean): boolean {
  return !remote && supportsApplicationFeature(protocol, HISTORY_LINKS_FEATURE);
}

/**
 * Whether this window searches past chats (application 28.79, memory and
 * history M11a). Local and SSH only: a remote lease is refused the route.
 */
export function searchOffered(protocol: Protocol, remote: boolean): boolean {
  return !remote && supportsApplicationFeature(protocol, HISTORY_SEARCH_FEATURE);
}

/**
 * Why the conversation view opens or not: `remote` on a remote transport,
 * `unknown` while the host's version is not read yet, `failed` when that read
 * failed, `old` on a host without the feature, else `yes`.
 */
export type LinksState = 'remote' | 'unknown' | 'failed' | 'old' | 'yes';

export function linksState(
  protocol: Protocol,
  remote: boolean,
  versionFailed: boolean,
): LinksState {
  if (remote) return 'remote';
  if (!protocol) return versionFailed ? 'failed' : 'unknown';
  return linksOffered(protocol, remote) ? 'yes' : 'old';
}
