import { existsSync, mkdirSync, readFileSync, watch } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { atomicPrivateJson } from '@puddle/shared/node';

/**
 * A process's own idle figures for `scripts/peer-idle-cost.mjs` (peer agents
 * X23). Off unless the home holds `test-idle-probe`. Then the fixture daemon
 * and each fixture owner watch `idle-probe/requests` and, for each new request
 * number, write their CPU time, resource usage, event-loop iterations, memory
 * and the timers that keep their loop alive to `idle-probe/replies/<name>.json`.
 *
 * A directory watch arms no timer and wakes the process only when the
 * harness writes a request, so the probe adds nothing while it is idle.
 */
export interface IdleProbeRequest {
  seq: number;
  /** The fixture daemon writes a fresh connection lease to its ready file. */
  lease?: boolean;
}

export function startIdleProbe(
  home: string,
  name: string,
  onRequest?: (request: IdleProbeRequest) => void,
): void {
  if (!existsSync(join(home, 'test-idle-probe'))) return;
  const requests = join(home, 'idle-probe', 'requests');
  const replies = join(home, 'idle-probe', 'replies');
  mkdirSync(requests, { recursive: true, mode: 0o700 });
  mkdirSync(replies, { recursive: true, mode: 0o700 });
  let last = 0;
  const answer = () => {
    let request: IdleProbeRequest;
    try {
      request = JSON.parse(
        readFileSync(join(requests, 'request.json'), 'utf8'),
      ) as IdleProbeRequest;
    } catch {
      return; // A request still being renamed into place: the next event reads it.
    }
    if (!Number.isInteger(request.seq) || request.seq <= last) return;
    last = request.seq;
    // A probe must never end the process it measures: a failed reply is missed, not thrown.
    try {
      onRequest?.(request);
      const resources = process.getActiveResourcesInfo();
      atomicPrivateJson(join(replies, `${name}.json`), {
        seq: request.seq,
        pid: process.pid,
        cpu: process.cpuUsage(),
        rusage: process.resourceUsage(),
        loop: performance.nodeTiming.uvMetricsInfo,
        memory: process.memoryUsage(),
        timers: resources.filter((type) => type === 'Timeout').length,
        resources,
      });
    } catch {
      // The harness times out on the missing reply and says so.
    }
  };
  watch(requests, answer).unref();
}
