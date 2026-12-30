import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  readDesktopInstallation,
  recordDesktopInstallation,
} from '../../lib/installation/component-versions.js';
import {
  applyDesktopUpdate,
  desktopAppInstallPath,
  findInstalledDesktopApp,
  isDesktopAppRunning,
  stageLocalDesktopUpdate,
} from '../../lib/installation/desktop-update.js';
import type { SourceBuild } from '../../lib/installation/source/types.js';
import { CliError, type Logger } from '../../lib/types.js';
import { ask } from '../prompt.js';

export async function installSourceDesktop(built: SourceBuild, logger: Logger): Promise<number> {
  if (
    (process.platform === 'darwin' && !built.archive.endsWith('.zip')) ||
    (process.platform === 'linux' && !built.archive.endsWith('.AppImage'))
  )
    throw new CliError(
      'unsupported_platform',
      'Desktop installation needs a macOS ZIP on macOS or an AppImage on Linux',
    );
  let target: string;
  if (process.platform === 'darwin') {
    const installed = await findInstalledDesktopApp();
    target = installed?.appPath ?? (await desktopAppInstallPath())!;
    if (await isDesktopAppRunning(target))
      throw new CliError(
        'already_running',
        'Quit Puddle before replacing the desktop app',
        `The completed build is retained at ${built.archive}`,
      );
  } else {
    const recorded = readDesktopInstallation();
    if (recorded?.path.endsWith('.AppImage') && existsSync(recorded.path)) target = recorded.path;
    else {
      const directory = await ask('Where should the AppImage be stored?', '~/puddle');
      target = join(
        directory.startsWith('~/') ? join(homedir(), directory.slice(2)) : resolve(directory),
        'Puddle.AppImage',
      );
    }
  }
  await mkdir(dirname(target), { recursive: true });
  const staged = await stageLocalDesktopUpdate(built.archive, built.version, { logger });
  // Reinspect after staging; never signal or relaunch the user's desktop here.
  if (process.platform === 'darwin' && (await isDesktopAppRunning(target)))
    throw new CliError('already_running', 'Quit Puddle before replacing the desktop app');
  await applyDesktopUpdate(staged, { targetPath: target, detach: false, relaunch: false, logger });
  recordDesktopInstallation({
    path: target,
    version: built.version,
    displayVersion: built.displayVersion,
    protocol: built.protocol,
  });
  logger.info(`Installed source desktop at ${target}. Open it to use the new build.`);
  return 0;
}
