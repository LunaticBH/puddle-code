import type { CompilationCommandRunner } from '../../compilation/process.js';
import { supervisorCommand } from '../services.js';
import { serviceIsStopped } from './stopped.js';
import { inspectSystemdProperties, systemdServiceProperties } from './systemd.js';
import { validServiceTarget, type ServiceTarget } from './target.js';

/**
 * A runtime owner the resident Windows supervisor parents (stage 2 plan,
 * S2-7). Nothing records one yet: dispatch and removal through the
 * supervisor arrive with S2-9.
 */
export interface WindowsRuntimeTarget {
  kind: 'windows';
  name: string;
  domain: string | null;
}

/** Stronger than stopped: no registered job/unit remains. Retained source files stay intact. */
export async function serviceIsRemoved(
  home: string,
  target: ServiceTarget | WindowsRuntimeTarget,
  run?: CompilationCommandRunner,
): Promise<boolean> {
  // Unknown is never absent: until the supervisor can answer, nothing proves removal.
  if (target.kind === 'windows')
    throw new Error('Windows runtime supervisor removal is not available yet (stage 4)');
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
