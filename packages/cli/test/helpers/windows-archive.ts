import { execFile } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { hostReleaseCapabilities } from '@puddle/shared';
import { system32Path } from '@puddle/shared/node/platform';
import type { SmokeRunner } from '../../src/lib/installation/windows/smoke.js';

/**
 * Windows host archive fixtures for the S4-9 installer tests: zips laid out
 * as scripts/lib/host-archive/layout.mjs lays a Windows one, made by
 * System32 tar.exe (hidden), a smoke runner that answers for the version in
 * a generation's path, and a loopback release server. Windows only.
 */

const exec = promisify(execFile);

export interface WindowsArchiveFixture {
  zip: string;
  bytes: Buffer;
}

export async function windowsArchive(
  dir: string,
  version: string,
  options: { node?: string; manifestRuntime?: string; databaseSchema?: number } = {},
): Promise<WindowsArchiveFixture> {
  const root = join(dir, `puddled-v${version}`);
  mkdirSync(join(root, 'bin'), { recursive: true });
  mkdirSync(join(root, 'daemon'), { recursive: true });
  writeFileSync(join(root, 'VERSION'), `${version}\n`);
  writeFileSync(join(root, 'PROTOCOL'), '28.41\n');
  writeFileSync(join(root, 'RUNTIME_PROTOCOL'), '1.3\n');
  // Valid release metadata only when a test names its database ceiling (S4-12).
  writeFileSync(
    join(root, 'HOST_CAPABILITIES.json'),
    options.databaseSchema === undefined
      ? '{}\n'
      : `${JSON.stringify(hostReleaseCapabilities(version, options.databaseSchema))}\n`,
  );
  writeFileSync(
    join(root, 'release-manifest-v2.json'),
    JSON.stringify({
      format: 2,
      version,
      components: { daemon: version, runtime: options.manifestRuntime ?? version },
    }),
  );
  if (options.node !== undefined) copyFileSync(options.node, join(root, 'bin', 'node.exe'));
  else writeFileSync(join(root, 'bin', 'node.exe'), 'placeholder');
  for (const [name, line] of [
    ['puddled', `puddled ${version} (protocol 28.41)`],
    ['puddler', `puddler ${version} (runtime protocol 1.3)`],
  ] as const)
    writeFileSync(
      join(root, 'daemon', `${name}.mjs`),
      `if (process.argv.includes('--version')) console.log(${JSON.stringify(line)});\n`,
    );
  writeFileSync(join(root, 'daemon', 'host-update.mjs'), 'process.exit(9);\n');
  const zip = join(dir, `puddled-v${version}-win32-x64.zip`);
  await exec(system32Path('tar.exe'), ['-a', '-cf', zip, '-C', dir, `puddled-v${version}`], {
    windowsHide: true,
    timeout: 120_000,
  });
  return { zip, bytes: readFileSync(zip) };
}

/** Answers each smoke test for the release named in its generation's path. */
export const fakeWindowsSmoke: SmokeRunner = async (_node, args) => {
  const executable = /puddler\.mjs$/.test(args[0]!) ? 'puddler' : 'puddled';
  const version = /versions\\([^~\\]+)~/.exec(args[0]!)?.[1] ?? '';
  return {
    error: null,
    stdout:
      executable === 'puddler'
        ? `puddler ${version} (runtime protocol 1.3)\n`
        : `puddled ${version} (protocol 28.41)\n`,
    stderr: '',
  };
};

/** Task Scheduler's PowerShell, which no test may reach. */
export const noWindowsTasks = {
  powershell: () => {
    throw new Error('Task Scheduler must not be asked in tests');
  },
};

/**
 * A loopback stand-in for the release host: serves each fixture zip and a
 * SHA256SUMS per release, and a fetch that sends GitHub URLs to it.
 */
export async function loopbackReleases(
  releases: Record<string, { name: string; bytes: Buffer; sums: string }>,
): Promise<{ server: Server; fetch: typeof fetch; urls: string[] }> {
  const server = createServer((request, response) => {
    const match = /\/releases\/download\/v([^/]+)\/([^/]+)$/.exec(request.url ?? '');
    const release = match ? releases[match[1]!] : undefined;
    if (release !== undefined && match![2] === release.name) response.end(release.bytes);
    else if (release !== undefined && match![2] === 'SHA256SUMS') response.end(release.sums);
    else response.writeHead(404).end();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  const port = (server.address() as { port: number }).port;
  const urls: string[] = [];
  const local = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input).replace('https://github.com', `http://127.0.0.1:${port}`);
    urls.push(url);
    return fetch(url, init);
  }) as typeof fetch;
  return { server, fetch: local, urls };
}
