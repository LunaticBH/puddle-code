import { existsSync, watch } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startDaemon } from '../../../daemon/dist/daemon.js';

if (!process.env.PUDDLE_HOME?.includes('puddle-auth-e2e-'))
  throw new Error('An isolated test home is required');
// Deterministic subprocess: PTY input is logged exactly once by this fake agent.
const fake = {
  id: 'fake',
  displayName: 'Test agent',
  binary: process.execPath,
  capabilities: {
    resume: true,
    presetSessionId: true,
    skipPermissions: false,
    migratableSessions: false,
  },
  env: () => ({}),
  checkLoggedIn: async () => true,
  launchArgs: () => [fileURLToPath(new URL('./fake-agent.mjs', import.meta.url))],
  resumeArgs: () => [fileURLToPath(new URL('./fake-agent.mjs', import.meta.url))],
  loginArgs: () => ['-c', 'exit 0'],
  resolveSessionRef: async (options) => `fake-${options.sessionId}`,
  hasConversation: () => true,
  statusPatterns: { waitingInput: [/READY/], busy: [/BUSY/] },
};
let stopping = false;
const started = {};
/** The SIGTERM close, also run when a Shut down asks a nohup daemon to exit (P4). */
const close = () => {
  if (stopping || !started.daemon) return;
  stopping = true;
  void started.daemon.stop().then(() => process.exit(0));
};
const daemon = await startDaemon({
  // This fixture exercises legacy interruption and authority recovery. A Shut down needs the
  // runtime launcher's fence, so its e2e asks for independent runtimes, with none installed.
  ...(process.env.PUDDLE_E2E_INDEPENDENT === '1' ? {} : { runtime: false }),
  home: process.env.PUDDLE_HOME,
  port: 0,
  adapters: [fake],
  version: '0.1.13',
  statusQuietMs: 20,
  exit: close,
});
started.daemon = daemon;
process.send?.({ port: daemon.port });
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, close);
/**
 * A daemon the harness did not start itself, such as one the helper starts detached, has no
 * handle the harness holds. A file the harness writes in the test home asks it to run the same
 * close, so cleanup never signals a recorded pid. Watched, never polled.
 */
const stopFile = process.env.PUDDLE_E2E_STOP_FILE;
if (stopFile) {
  if (dirname(stopFile) !== process.env.PUDDLE_HOME)
    throw new Error('The stop file is not private');
  const requested = () => {
    if (existsSync(stopFile)) close();
  };
  watch(dirname(stopFile), requested).unref();
  requested();
}
