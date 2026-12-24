/**
 * The worker side of a history worker's channel (memory and history, roadmap
 * D17). A history worker is a child process of puddled with a private IPC
 * channel. This module is the only place the worker touches that channel.
 *
 * - `post` sends one message and counts it until Node has written it.
 * - `close` disconnects only after every message posted before it has been
 *   written, so a large last reply is never dropped. It adds no timer.
 * - `onLost` runs once when the work must stop without a `close` message:
 *   puddled has gone (the channel closed), or the service manager asked the
 *   worker to stop (`SIGTERM`, or `SIGINT` from a terminal). The runner treats
 *   it as a close, so the running task ends at its next safe boundary and the
 *   index is closed. A worker stuck in native code runs none of this, and is
 *   ended by puddled's kill after the drain deadline instead.
 * - An exception nothing caught ends the worker with `HISTORY_WORKER_CRASH_EXIT`,
 *   so puddled reports it as a crash.
 */

/** The argument that marks a process as a history worker, followed by its id. */
export const HISTORY_WORKER_FLAG = '--history-worker';
/** The exit code of a worker that met an exception nothing caught. */
export const HISTORY_WORKER_CRASH_EXIT = 70;

/** A message channel to puddled, as the runner sees it. */
export interface HistoryWorkerPort {
  onMessage(listener: (message: unknown) => void): void;
  post(message: unknown): void;
  /** Ends the channel once every posted message has been written. Safe to call twice. */
  close(): void;
  /** Runs once when puddled has gone or the worker was asked to stop. */
  onLost(listener: () => void): void;
}

/** Whether this process was started by puddled as a history worker. */
export function isHistoryWorkerProcess(): boolean {
  return typeof process.send === 'function' && process.argv.includes(HISTORY_WORKER_FLAG);
}

/** The id puddled gave this worker, or 0 outside a worker. Never an OS id. */
export function historyWorkerId(): number {
  const at = process.argv.indexOf(HISTORY_WORKER_FLAG);
  const id = at >= 0 ? Number(process.argv[at + 1]) : NaN;
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

/** The channel of this worker process. Throws outside a worker. */
export function processPort(): HistoryWorkerPort {
  const send = process.send?.bind(process);
  if (!send || !isHistoryWorkerProcess()) {
    throw new Error('the history worker runs only as a process puddled started');
  }
  const crash = () => process.exit(HISTORY_WORKER_CRASH_EXIT);
  process.on('uncaughtException', crash);
  process.on('unhandledRejection', crash);
  let inFlight = 0;
  let closing = false;
  const disconnect = () => {
    if (process.connected) process.disconnect();
  };
  return {
    onMessage(listener) {
      process.on('message', listener);
    },
    post(message) {
      if (!process.connected) return;
      inFlight++;
      // With a callback, a send on a channel that has just closed reports
      // there rather than as an `error` event.
      send(message, undefined, {}, () => {
        inFlight--;
        if (closing && inFlight === 0) disconnect();
      });
    },
    close() {
      closing = true;
      if (inFlight === 0) disconnect();
    },
    onLost(listener) {
      let lost = false;
      const once = () => {
        if (lost) return;
        lost = true;
        listener();
      };
      process.once('disconnect', once);
      process.on('SIGTERM', once);
      process.on('SIGINT', once);
    },
  };
}
