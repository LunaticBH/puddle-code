/** Shipped host import closures, analysed with the same shared aliases as the archive build. */
import { resolve } from 'node:path';
import { build } from 'esbuild';

/** Aliases for shared source; subpaths precede their parents because esbuild aliases prefixes. */
export const sharedAliases = (root) => ({
  '@puddle/shared/node/host-control': resolve(root, 'packages/shared/src/node/host-control.ts'),
  '@puddle/shared/node/platform': resolve(root, 'packages/shared/src/node/platform.ts'),
  '@puddle/shared/node': resolve(root, 'packages/shared/src/node/security.ts'),
  '@puddle/shared': resolve(root, 'packages/shared/src/index.ts'),
});

/** Repository-relative input paths that reach each shipped host component. */
export async function hostClosures(root) {
  const result = await build({
    absWorkingDir: root,
    entryPoints: {
      daemon: 'packages/daemon/src/index.ts',
      runtime: 'packages/daemon/src/runtime/index.ts',
      worker: 'packages/daemon/src/updates/worker/index.ts',
      connector: 'packages/connector/src/index.ts',
    },
    outdir: '/tmp/puddle-release-analysis',
    write: false,
    metafile: true,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['node-pty', 'better-sqlite3', 'bufferutil', 'utf-8-validate'],
    alias: sharedAliases(root),
    logLevel: 'silent',
  });
  const inputs = (name) =>
    new Set(
      Object.entries(result.metafile.outputs)
        .filter(([path]) => path.endsWith(`/${name}.js`))
        .flatMap(([, output]) =>
          Object.entries(output.inputs)
            .filter(([, input]) => input.bytesInOutput > 0)
            .map(([path]) => path),
        ),
    );
  return {
    runtime: inputs('runtime'),
    daemon: new Set([...inputs('daemon'), ...inputs('worker'), ...inputs('connector')]),
  };
}
