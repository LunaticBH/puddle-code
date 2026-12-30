import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { SourceRunner } from './types.js';

export async function buildDesktopSource(options: {
  root: string;
  directory: string;
  version: string;
  platform: string;
  arch: string;
  node: string;
  run: SourceRunner;
}): Promise<string> {
  const { root, directory, version, platform, arch, node, run } = options;
  const mac = platform === 'darwin';
  const name = `puddle-desktop-v${version}-${platform}-${arch}.${mac ? 'zip' : 'AppImage'}`;
  await run(
    'pnpm',
    [
      'exec',
      node,
      join(root, 'packages/desktop/scripts/package.mjs'),
      ...(mac
        ? ['--mac', 'zip', '-c.mac.identity=-', '-c.mac.hardenedRuntime=false']
        : ['--linux', 'AppImage']),
      `--${arch}`,
      `-c.directories.output=${directory}`,
      `-c.artifactName=${name}`,
    ],
    { cwd: join(root, 'packages/desktop') },
  );
  const archive = join(directory, name);
  const hash = createHash('sha256');
  await pipeline(createReadStream(archive), hash);
  await writeFile(`${archive}.sha256`, `${hash.digest('hex')}  ${basename(archive)}\n`);
  return archive;
}
