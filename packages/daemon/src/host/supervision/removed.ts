import type { CompilationCommandRunner } from '../../compilation/process.js';
import { supervisorCommand } from '../services.js';
import { serviceIsStopped } from './stopped.js';
import { inspectSystemdProperties, systemdServiceProperties } from './systemd.js';
import { validServiceTarget, type ServiceTarget } from './target.js';
import {
  windowsRuntimeRemoved,
  type WindowsSupervisorClient,
} from '../../runtime/lifecycle/windows.js';

/**
 * A runtime owner the resident Windows supervisor parents (stage 2 plan,
 * S2-7, S2-9), named `puddler-<host key>-<runtime id>.process`.
 */
export interface WindowsRuntimeTarget {
  kind: 'windows';
  name: string;
  domain: string | null;
}

const WINDOWS_RUNTIME_NAME =
  /^puddler-[a-f0-9]{8}-([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\.process$/i;

/** Stronger than stopped: no registered job/unit remains. Retained source files stay intact. */
export async function serviceIsRemoved(
  home: string,
  target: ServiceTarget | WindowsRuntimeTarget,
  run?: CompilationCommandRunner,
  supervisor?: WindowsSupervisorClient,
): Promise<boolean> {
  // The home's supervisor answers for its owners; unknown is never absent.
  if (target.kind === 'windows') {
    const id = WINDOWS_RUNTIME_NAME.exec(target.name)?.[1];
    if (id === undefined || target.domain !== null)
      throw new Error('Invalid Windows runtime target');
    return windowsRuntimeRemoved(home, id, supervisor);
  }
  validServiceTarget(target);
  if (target.kind === 'launchd') return serviceIsStopped(home, target, run);
  // A missing user manager must never be mistaken for an absent unit.
  await supervisorCommand(home, run)('systemctl', ['--user', 'show-environment']);
  const values = await inspectSystemdProperties(home, target, systemdServiceProperties, run, true);
  const expected = new Map([
    ['Id', target.name],
    ['LoadState', 'not-found'],
    ['ActiveState', 'inactive'],
    ['SubState', 'dead'],
    ['MainPID', '0'],
    ['NeedDaemonReload', 'no'],
  ]);
  return values !== null && [...expected].every(([key, value]) => values.get(key) === value);
}
