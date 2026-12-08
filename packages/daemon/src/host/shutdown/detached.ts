import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resolvePaths } from '../../paths.js';
import { readRuntime } from '../../runtime-file.js';
import { readSupervisorMarker } from '../supervision/marker.js';

/** The pid file install.sh writes beside the nohup daemon it starts. Bounded and strict. */
export async function readDetachedDaemonPid(home: string): Promise<number | null> {
  try {
    const text = await readFile(join(home, 'puddled.pid'), 'utf8');
    if (text.length > 24 || !/^[1-9][0-9]{0,9}\n?$/.test(text)) return null;
    return Number(text.trim());
  } catch {
    return null;
  }
}

/**
 * Shut down (P4) may ask this daemon to exit itself only when no service manager supervises
 * it: the installer's marker says nohup, and the pid it recorded and the pid in runtime.json
 * both name this process. Nothing here signals or probes another process.
 */
export async function detachedDaemonExitPermitted(
  home: string,
  pid: number,
  uid: number,
): Promise<boolean> {
  try {
    if ((await readSupervisorMarker(home, uid)) !== 'nohup') return false;
  } catch {
    return false;
  }
  return (
    (await readDetachedDaemonPid(home)) === pid && readRuntime(resolvePaths(home))?.pid === pid
  );
}
