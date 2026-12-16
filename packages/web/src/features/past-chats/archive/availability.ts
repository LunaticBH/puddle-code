import {
  HISTORY_ARCHIVE_FEATURE,
  HISTORY_IMPORT_FEATURE,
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
