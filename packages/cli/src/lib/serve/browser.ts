import { spawn, type SpawnOptions } from 'node:child_process';
import { system32Path } from '@puddle/shared/node/platform';

/** The opener for one platform: its programme, arguments and spawn options. */
export function browserCommand(
  url: string,
  platform: NodeJS.Platform = process.platform,
): { bin: string; args: string[]; options: SpawnOptions } {
  if (platform === 'win32') {
    // rundll32 (named by its System32 path, never searched for in the working
    // directory) is a GUI programme, so no console (and no console window)
    // exists to hide, and the URL never passes through cmd.exe's parser
    // (`&` in a query string would end a `cmd /c start` command). It keeps
    // the default show state: `windowsHide` would hand SW_HIDE on to the
    // browser it opens.
    return {
      bin: system32Path('rundll32.exe'),
      args: ['url.dll,FileProtocolHandler', url],
      options: { stdio: 'ignore', detached: true },
    };
  }
  return {
    bin: platform === 'darwin' ? 'open' : 'xdg-open',
    args: [url],
    options: { stdio: 'ignore', detached: true },
  };
}

/**
 * Best-effort browser launch — hand-rolled to keep the dependency count at
 * zero. Failure is non-fatal by contract: callers always print the URL too.
 */
export function openBrowser(
  url: string,
  platform: NodeJS.Platform = process.platform,
  spawnBrowser?: typeof spawn,
): boolean {
  const command = browserCommand(url, platform);
  try {
    // windows-hide-exempt: the browser must open visibly (see browserCommand)
    const child = (spawnBrowser ?? spawn)(command.bin, command.args, command.options);
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}
