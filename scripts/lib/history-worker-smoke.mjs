import { spawnSync } from 'node:child_process';

/**
 * Starts the staged history worker bundle with the staged Node and its
 * `--self-test` flag (memory and history M3). The bundle starts itself as a
 * hidden worker process through the real host, opens better-sqlite3 and yauzl there,
 * drains and exits. Passing means the process printed its one line and exited
 * by itself with status 0 inside the timeout: a worker or handle left behind
 * keeps the process alive, and the timeout then fails the check.
 *
 * Runs on every platform. The child is hidden and gets no input.
 */
export function smokeHistoryWorker(bundle, nodePath, { cwd, timeoutMs = 60_000 } = {}) {
  const result = spawnSync(nodePath, [bundle, '--self-test'], {
    ...(cwd ? { cwd } : {}),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: timeoutMs,
    maxBuffer: 64 * 1024,
    windowsHide: true,
  });
  const out = (result.stdout ?? '').trim();
  if (
    result.error ||
    result.status !== 0 ||
    !/^puddle history worker ok sqlite \d+\.\d+/.test(out)
  ) {
    const reason = result.error
      ? result.error.message
      : `status ${result.status}, signal ${result.signal}`;
    throw new Error(
      `history worker smoke test failed (${reason}): ${JSON.stringify(out)} ${JSON.stringify(
        (result.stderr ?? '').slice(-2048),
      )}`,
    );
  }
  return out;
}
