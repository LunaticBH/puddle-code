/**
 * The fixed refusals of the host updater's worker modes on Windows hosts
 * (stage 4 plan, S4-8). Managed host updates have no Windows worker
 * lifetime, so the coordinator answers `unsupported` before any operation
 * exists; a direct invocation is refused here before anything is read or
 * written. Only `--version` and `--start-daemon` run on Windows.
 */
export const WINDOWS_WORKER_REFUSAL =
  'Managed host update workers are not available on Windows hosts';
export const WINDOWS_CONTINUATION_REFUSAL =
  'Offline host update continuation and recovery are not available on Windows hosts';

/** Prints the refusal for `args` and exits 1. */
export function refuseWindowsWorker(
  args: readonly string[],
  exit: (code: number) => never = (code) => process.exit(code),
): never {
  const continuation = ['--recovery', '--dispatch-recovery', '--participating-recovery'].includes(
    args[4] ?? '',
  );
  console.error(continuation ? WINDOWS_CONTINUATION_REFUSAL : WINDOWS_WORKER_REFUSAL);
  return exit(1);
}
