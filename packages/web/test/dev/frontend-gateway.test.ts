/**
 * The development frontend gateway turns off Node's whole-request timeout on
 * Vite's listener, as the daemon and the CLI gateway do (fork 87, X2): Vite pipes
 * an export upload's body to the gateway, and a slow SSH upload of many GiB
 * must not be cut at Node's five minutes. A fake listener stands in for Vite's,
 * and `listening` is never sent, so no gateway, daemon connection or port is
 * opened.
 */
import { EventEmitter } from 'node:events';
import { expect, it } from 'vitest';
import { frontendGateway } from '../../plugins/frontend-gateway';

it("sets requestTimeout to 0 on Vite's listener before it listens", () => {
  const listener = Object.assign(new EventEmitter(), { requestTimeout: 300_000 });
  const plugin = frontendGateway();
  const configure = plugin.configureServer as (server: unknown) => unknown;
  configure({ httpServer: listener, middlewares: { use: () => undefined } });
  expect(listener.requestTimeout).toBe(0);
  // The gateway itself starts only once Vite listens.
  expect(listener.listenerCount('listening')).toBe(1);
});
