import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { runSource } from '../../src/cli/management/source.js';
import type { SourceBuild } from '../../src/lib/installation/source/types.js';

const f = vi.hoisted(() => ({
  build: vi.fn(),
  buildAll: vi.fn(),
  standalone: vi.fn(),
  replace: vi.fn(),
  install: vi.fn(),
  desktop: vi.fn(),
  spawn: vi.fn(),
  open: vi.fn(),
  isFile: vi.fn(),
  file: vi.fn(),
}));
vi.mock('../../src/lib/installation/source/build.js', () => ({
  buildSource: f.build,
  buildAllSources: f.buildAll,
}));
vi.mock('../../src/lib/installation/standalone-cli.js', () => ({
  standaloneInstallation: f.standalone,
  upgradeStandaloneCli: f.replace,
}));
vi.mock('../../src/cli/manage.js', () => ({ runInstall: f.install }));
vi.mock('../../src/cli/management/source-desktop.js', () => ({ installSourceDesktop: f.desktop }));
vi.mock('../../src/lib/transport/open.js', () => ({ openHostTransport: f.open }));
vi.mock('../../src/lib/installation/source/file.js', () => ({
  isInstallFile: f.isFile,
  prepareInstallFile: f.file,
}));
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawn: f.spawn,
}));
afterEach(() => vi.resetAllMocks());
const logger = { info: vi.fn(), warn: vi.fn() };
const built: SourceBuild = {
  component: 'cli',
  version: '1.2.3',
  archive: '/build/cli.tar.gz',
  npmArchive: '/build/cli.tgz',
  directory: '/build',
};

it('installs supplied files without building and refuses Git options on files', async () => {
  f.isFile.mockResolvedValue(true);
  f.file.mockResolvedValue({ ...built, component: 'runtime' });
  f.install.mockResolvedValue(0);
  await runSource(
    { cmd: 'source', action: 'install', what: 'runtime', source: './archive.tar.gz' },
    logger,
  );
  expect(f.build).not.toHaveBeenCalled();
  expect(f.install).toHaveBeenCalledOnce();
  await expect(
    runSource(
      {
        cmd: 'source',
        action: 'install',
        what: 'runtime',
        source: './archive.tar.gz',
        ref: 'main',
      },
      logger,
    ),
  ).rejects.toThrow('--ref');
  expect(f.file).toHaveBeenCalledOnce();
});

it('does not change a standalone CLI into an npm installation for a mismatched file', async () => {
  f.isFile.mockResolvedValue(true);
  f.standalone.mockReturnValue({ root: '/standalone' });
  f.file.mockResolvedValue({ ...built, cliKind: 'npm' });
  await expect(
    runSource({ cmd: 'source', action: 'install', what: 'cli', source: './cli.tgz' }, logger),
  ).rejects.toThrow('standalone CLI needs');
  expect(f.replace).not.toHaveBeenCalled();
  expect(f.spawn).not.toHaveBeenCalled();
});

it('only builds when asked, and never starts installation after a failed build', async () => {
  f.build.mockResolvedValue(built);
  await runSource({ cmd: 'source', action: 'build', what: 'cli', source: '.' }, logger);
  expect(f.replace).not.toHaveBeenCalled();
  expect(f.spawn).not.toHaveBeenCalled();
  expect(f.install).not.toHaveBeenCalled();
  f.build.mockRejectedValue(new Error('compile failed'));
  await expect(
    runSource({ cmd: 'source', action: 'install', what: 'cli', source: '.' }, logger),
  ).rejects.toThrow('compile failed');
  expect(f.replace).not.toHaveBeenCalled();
  expect(f.spawn).not.toHaveBeenCalled();
});

it('retains the standalone prefix and uses the built archive without release discovery', async () => {
  const installed = {
    root: '/custom/puddle',
    release: '/custom/puddle/versions/old',
    launcher: '/custom/bin/puddle',
  };
  f.standalone.mockReturnValue(installed);
  f.build.mockResolvedValue(built);
  await runSource({ cmd: 'source', action: 'install', what: 'cli', source: '.' }, logger);
  expect(f.replace).toHaveBeenCalledWith(installed, '1.2.3', undefined, '/build/cli.tar.gz');
  expect(f.spawn).not.toHaveBeenCalled();
});

it('replaces an npm CLI with a packed snapshot rather than a link to the checkout', async () => {
  f.standalone.mockReturnValue(null);
  f.build.mockResolvedValue(built);
  f.spawn.mockImplementation(() => {
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('close', 0));
    return child;
  });
  await runSource({ cmd: 'source', action: 'install', what: 'cli', source: '.' }, logger);
  expect(f.spawn).toHaveBeenCalledWith(
    'npm',
    ['install', '-g', '/build/cli.tgz'],
    expect.objectContaining({ cwd: '/build' }),
  );
});

it.each(['daemon', 'runtime'] as const)(
  'uses ordinary coordinated %s installation with the exact built version and archive',
  async (what) => {
    f.build.mockResolvedValue({ ...built, component: what });
    f.install.mockResolvedValue(0);
    await runSource({ cmd: 'source', action: 'install', what, source: '.' }, logger);
    expect(f.install).toHaveBeenCalledWith(
      { cmd: 'install', what, version: '1.2.3', tarball: '/build/cli.tar.gz', host: undefined },
      logger,
    );
  },
);

it('routes desktop separately and refuses incompatible remote platforms before building', async () => {
  f.build.mockResolvedValue({ ...built, component: 'desktop' });
  f.desktop.mockResolvedValue(0);
  await runSource({ cmd: 'source', action: 'install', what: 'desktop', source: '.' }, logger);
  expect(f.desktop).toHaveBeenCalledOnce();
  expect(f.install).not.toHaveBeenCalled();
  f.build.mockClear();
  const dispose = vi.fn();
  f.open.mockResolvedValue({ exec: async () => ({ code: 0, stdout: 'Other unknown' }), dispose });
  await expect(
    runSource(
      { cmd: 'source', action: 'install', what: 'runtime', source: '.', host: 'user@host' },
      logger,
    ),
  ).rejects.toMatchObject({ code: 'unsupported_platform' });
  expect(f.build).not.toHaveBeenCalled();
  expect(dispose).toHaveBeenCalledOnce();
});

it('builds all components before installing any, and replaces the CLI last', async () => {
  const order: string[] = [];
  f.standalone.mockReturnValue({ root: '/standalone' });
  f.buildAll.mockImplementation(async () => {
    expect(f.install).not.toHaveBeenCalled();
    expect(f.desktop).not.toHaveBeenCalled();
    expect(f.replace).not.toHaveBeenCalled();
    order.push('build');
    return ['daemon', 'runtime', 'desktop', 'cli'].map((component) => ({ ...built, component }));
  });
  f.install.mockImplementation(async (command) => {
    order.push(command.what);
    return 0;
  });
  f.desktop.mockImplementation(async () => {
    order.push('desktop');
    return 0;
  });
  f.replace.mockImplementation(async () => {
    order.push('cli');
    return 0;
  });
  await runSource({ cmd: 'source', action: 'build', what: 'all', source: '.' }, logger);
  expect(order).toEqual(['build']);
  order.length = 0;
  await runSource({ cmd: 'source', action: 'install', what: 'all', source: '.' }, logger);
  expect(order).toEqual(['build', 'daemon', 'runtime', 'desktop', 'cli']);
});

it('does not install after an all-component build failure and stops on installation failure', async () => {
  const command = { cmd: 'source', action: 'install', what: 'all', source: '.' } as const;
  f.buildAll.mockRejectedValue(new Error('desktop build failed'));
  await expect(runSource(command, logger)).rejects.toThrow('desktop build failed');
  expect(f.install).not.toHaveBeenCalled();
  f.buildAll.mockResolvedValue(
    ['daemon', 'runtime', 'desktop', 'cli'].map((component) => ({ ...built, component })),
  );
  f.install.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
  expect(await runSource(command, logger)).toBe(1);
  expect(f.install).toHaveBeenCalledTimes(2);
  expect(f.desktop).not.toHaveBeenCalled();
  expect(f.replace).not.toHaveBeenCalled();
  f.isFile.mockResolvedValue(true);
  f.buildAll.mockClear();
  await expect(runSource(command, logger)).rejects.toThrow('explicit component');
  expect(f.buildAll).not.toHaveBeenCalled();
});
