export function changelogPath(repo: string, version: string): string;

/** Exact archived release, or the current development version's Unreleased section. */
export function releaseNotes(repo: string, version: string): string | null;
