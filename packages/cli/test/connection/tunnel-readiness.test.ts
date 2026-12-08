import { expect, it, vi } from 'vitest';
import { tunnelReadiness } from '../../src/lib/connection/tunnel-readiness.js';
import { CliError } from '../../src/lib/types.js';

function lease(suspended = false) {
  return {
    suspended,
    ensureRunning: vi.fn(async () => {
      if (suspended) throw new CliError('daemon_unreachable', 'puddled was shut down');
    }),
  };
}

it('accepts the forward on its listener alone once Shut down stopped the host', async () => {
  const probe = vi.fn(async () => false);
  let stopped = false;
  const ready = tunnelReadiness({ stoppedOnRequest: () => stopped, probe });
  expect(await ready(7000)).toBe(false);
  expect(probe).toHaveBeenCalledOnce();
  // A dropped link reconnects once and goes quiet: no probe of a daemon stopped on purpose.
  stopped = true;
  expect(await ready(7000)).toBe(true);
  expect(probe).toHaveBeenCalledOnce();
});

it('never restarts or probes a suspended attached daemon, and nothing rejects', async () => {
  const suspended = lease(true);
  const probe = vi.fn(async () => true);
  const ready = tunnelReadiness({ lease: suspended, stoppedOnRequest: () => false, probe });
  await expect(ready(7000)).resolves.toBe(true);
  expect(suspended.ensureRunning).not.toHaveBeenCalled();
  expect(probe).not.toHaveBeenCalled();
});

it('treats a failed attached restart as a forward that is not ready', async () => {
  const failing = {
    suspended: false,
    ensureRunning: vi.fn(async () => {
      throw new CliError('daemon_start_timeout', 'puddled exited while starting');
    }),
  };
  const probe = vi.fn(async () => true);
  const ready = tunnelReadiness({ lease: failing, stoppedOnRequest: () => false, probe });
  await expect(ready(7000)).resolves.toBe(false);
  expect(probe).not.toHaveBeenCalled();
  // An attached daemon that runs is restarted if needed, then probed end to end.
  const running = lease();
  const ok = tunnelReadiness({ lease: running, stoppedOnRequest: () => false, probe });
  await expect(ok(7000)).resolves.toBe(true);
  expect(running.ensureRunning).toHaveBeenCalledOnce();
  expect(probe).toHaveBeenCalledWith(7000);
});
