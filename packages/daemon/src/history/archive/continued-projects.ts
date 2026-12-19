/**
 * Which `continued` records the archive list keeps (memory and history M16c,
 * contract V19): a record is a cache and names a chat project, so only
 * records whose project is still a chat project of the profile are shown.
 * One SQLite query per list request.
 */
import type { ProjectStore } from '../../db/stores/projects.js';

export function continuedProjectsOf(
  projects: Pick<ProjectStore, 'list'>,
): (profile: string) => ReadonlySet<string> {
  return (profile) =>
    new Set(
      projects
        .list(profile)
        .filter((project) => project.kind === 'chat')
        .map((project) => project.id),
    );
}
