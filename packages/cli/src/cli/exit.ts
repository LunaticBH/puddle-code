export interface ExitCliOptions {
  /** Injected for tests; this machine's platform by default. */
  platform?: NodeJS.Platform;
  /** Test seam for process.exit. */
  exit?: (code: number) => void;
  /** Test seam for the forced exit's timer. */
  setTimer?: (callback: () => void, ms: number) => { unref(): unknown };
}

/**
 * Leave with `code`. POSIX exits at once, as before. On Windows an immediate
 * process.exit can abort Node itself ("Assertion failed: !(handle->flags &
 * UV_HANDLE_CLOSING)" in libuv's async.c, exit status 0xC0000409, seen with
 * Node 24.19 in the fork, `8ff93b35`) while V8 still compiles fetch's
 * WebAssembly HTTP parser in the background after parallel requests. There
 * the code is set and the process ends once its event loop drains, or after a
 * second if something still holds it.
 */
export function exitCli(code: number, options: ExitCliOptions = {}): void {
  const platform = options.platform ?? process.platform;
  const exit = options.exit ?? ((status: number) => process.exit(status));
  if (platform !== 'win32') {
    exit(code);
    return;
  }
  process.exitCode = code;
  (options.setTimer ?? setTimeout)(() => exit(code), 1000).unref();
}
