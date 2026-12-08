/**
 * Bound on a Windows shutdown waiting for compile commands' and notebook
 * bridges' stops, from when they begin: a bridge's 3 s shutdown grace, then
 * its stop's 5 s (KernelBridge.close; a compile command's stop has 5 s,
 * CompilationService.dispose).
 */
export const EXECUTION_STOP_MS = 8_000;

/** The disposals whose stops `beginExecutionStops` starts: the daemon's, or a test's stand-ins. */
export interface ExecutionWork {
  /** CompilationService.dispose, which waits for its commands' stops. */
  compilation: () => Promise<void>;
  /** NotebookKernels.dispose, which waits for its bridges' stops. */
  notebooks: () => Promise<void>;
}

/**
 * Starts the daemon stop's disposal of compile commands and notebook
 * kernels, and resolves to a wait for what is left of it.
 *
 * POSIX keeps its order: compile commands are signalled at once, notebook
 * bridges are closed before this resolves, and the returned wait resolves
 * at once.
 *
 * Windows begins both and resolves at once, so that their stops, each of
 * which reads the process table before it ends anything, run while the
 * daemon goes on to its PTYs' teardown instead of before it. The returned
 * wait resolves once both have been carried out, or `boundMs` after they
 * began, whichever is first: a daemon that exited sooner would leave what
 * they should end running. A failure of either is reported, never raised.
 */
export async function beginExecutionStops(
  work: ExecutionWork,
  platform: NodeJS.Platform = process.platform,
  boundMs: number = EXECUTION_STOP_MS,
): Promise<() => Promise<void>> {
  if (platform !== 'win32') {
    void work.compilation();
    await work.notebooks();
    return () => Promise.resolve();
  }
  const by = Date.now() + boundMs;
  const executed = Promise.all([work.compilation(), work.notebooks()]).catch((error: unknown) =>
    console.warn(`compile and notebook stops failed: ${(error as Error).message}`),
  );
  return () => within(executed, by - Date.now());
}

/** Once `promise` has settled, or after `ms`; never rejects. */
function within(promise: Promise<unknown>, ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    promise.then(done, done);
  });
}
