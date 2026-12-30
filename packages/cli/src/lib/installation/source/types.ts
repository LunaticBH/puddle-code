export type SourceComponent = 'cli' | 'desktop' | 'daemon' | 'runtime';

/** The shell owns process I/O; source preparation stays usable by other clients. */
export type SourceRunner = (
  command: string,
  args: string[],
  options: { cwd: string; capture?: boolean; timeoutMs?: number },
) => Promise<string>;

export interface SourceBuild {
  component: SourceComponent;
  version: string;
  archive: string;
  npmArchive?: string;
  directory: string;
  displayVersion?: string;
  protocol?: { major: number; minor: number };
  cliKind?: 'npm' | 'standalone';
}
