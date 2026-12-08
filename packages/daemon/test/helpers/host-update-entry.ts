import {
  constants,
  copyFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

/** Pinned helper with real native claims, using fake systemctl commands on every test OS. */
export async function buildHostUpdateEntry(
  root: string,
  options: { nativeBootIdentity?: boolean } = {},
) {
  const repo = fileURLToPath(new URL('../../../../', import.meta.url));
  const entry = join(root, 'daemon/host-update.mjs');
  const node = join(root, 'bin/node');
  mkdirSync(dirname(entry), { recursive: true, mode: 0o700 });
  mkdirSync(dirname(node), { recursive: true, mode: 0o700 });
  copyFileSync(process.execPath, node, constants.COPYFILE_FICLONE);
  writeFileSync(join(root, 'daemon/install.sh'), '');
  symlinkSync(join(repo, 'packages/daemon/node_modules'), join(root, 'daemon/node_modules'));
  await buildEntry(repo, entry, 'packages/daemon/src/updates/worker/index.ts', options);
  return { entry, node };
}

/**
 * The pinned helper as a Windows release lays it out (stage 4 plan, S4-8):
 * this run's node.exe copied to `bin\node.exe`, its native packages joined
 * under `daemon\node_modules`, and host-update.mjs built for the real platform (no
 * process.platform substitution), so its Windows branches run. Windows only.
 */
export async function buildWindowsHostUpdateEntry(root: string) {
  const repo = fileURLToPath(new URL('../../../../', import.meta.url));
  const entry = join(root, 'daemon', 'host-update.mjs');
  const node = join(root, 'bin', 'node.exe');
  mkdirSync(dirname(entry), { recursive: true });
  mkdirSync(dirname(node), { recursive: true });
  copyFileSync(process.execPath, node);
  // One junction per external, to its real directory: Windows resolves a
  // package manager's relative links against the path they are reached by,
  // so a junction to the workspace's node_modules would not find them.
  mkdirSync(join(root, 'daemon', 'node_modules'));
  for (const name of ['better-sqlite3', 'node-pty'])
    symlinkSync(
      realpathSync.native(join(repo, 'packages', 'daemon', 'node_modules', name)),
      join(root, 'daemon', 'node_modules', name),
      'junction',
    );
  await buildEntry(repo, entry, 'packages/daemon/src/updates/worker/index.ts', {
    platform: 'native',
  });
  return { entry, node };
}

/** Real connector management entry alongside an already prepared pinned host helper. */
export async function buildHostConnectorEntry(root: string): Promise<void> {
  const repo = fileURLToPath(new URL('../../../../', import.meta.url));
  await buildEntry(repo, join(root, 'daemon/connector.mjs'), 'packages/connector/src/index.ts');
}

async function buildEntry(
  repo: string,
  entry: string,
  source: string,
  options: { nativeBootIdentity?: boolean; platform?: 'linux' | 'native' } = {},
): Promise<void> {
  await build({
    entryPoints: [join(repo, source)],
    outfile: entry,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    external: ['node-pty', 'better-sqlite3', 'bufferutil', 'utf-8-validate'],
    alias: {
      '@puddle/shared/node/host-control': join(repo, 'packages/shared/src/node/host-control.ts'),
      '@puddle/shared/node/platform': join(repo, 'packages/shared/src/node/platform.ts'),
      '@puddle/shared/node': join(repo, 'packages/shared/src/node/security.ts'),
      '@puddle/shared': join(repo, 'packages/shared/src/index.ts'),
    },
    define: {
      __PUDDLED_VERSION__: '"0.4.0"',
      __PUDDLER_VERSION__: '"0.4.0"',
      __CONNECTOR_VERSION__: '"0.4.0"',
      ...(options.platform === 'native' ? {} : { 'process.platform': '"linux"' }),
    },
    banner: {
      js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
    },
    logLevel: 'warning',
    plugins: options.nativeBootIdentity
      ? [
          {
            name: 'fixture-native-boot-identity',
            setup(builder) {
              builder.onLoad({ filter: /shared\/src\/node\/installation\/boot\.ts$/ }, (args) => {
                const source = readFileSync(args.path, 'utf8');
                const expression = 'options.platform ?? process.platform';
                if (!source.includes(expression))
                  throw new Error('Kernel boot fixture no longer matches its reader');
                // Supervisor execution stays scripted Linux; kernel evidence comes
                // from the real test OS. No production boot-reading seam is added.
                return {
                  contents: source.replace(
                    expression,
                    `options.platform ?? ${JSON.stringify(process.platform)}`,
                  ),
                  loader: 'ts',
                };
              });
            },
          },
        ]
      : [],
  });
}
