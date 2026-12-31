import type { PerMessageDeflateOptions } from 'ws';

/** Negotiate on the daemon leg, before an SSH tunnel carries terminal output. */
export const terminalCompression: PerMessageDeflateOptions = {
  // Never let general WebSocket compression carry state across messages.
  // Only the opt-in redraw codec can reuse output from the same viewer.
  serverNoContextTakeover: true,
  clientNoContextTakeover: true,
  threshold: 1024,
  concurrencyLimit: 4,
  zlibDeflateOptions: { level: 1 },
};
