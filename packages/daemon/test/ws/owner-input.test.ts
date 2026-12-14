import { EventEmitter } from 'node:events';
import type { WSContext } from 'hono/ws';
import { describe, expect, it, vi } from 'vitest';
import { secret } from '@puddle/shared/node';
import { LeaseRegistry } from '../../src/security/leases.js';
import type { LogStore } from '../../src/logs/log-store.js';
import type { PtyManager } from '../../src/pty/pty-manager.js';
import type { TerminalTheme } from '../../src/pty/terminal-theme.js';
import type { SessionService } from '../../src/sessions/service.js';
import { WsGateway } from '../../src/ws/gateway.js';
import { HostAdmission } from '../../src/host/lifecycle/admission.js';

/**
 * The owner's keystrokes reach automatic continue (K13): a second decision
 * stored for a session is cancelled by any input its owner sends to one of its
 * terminals, before the input is forwarded. The gateway passes what a viewer
 * sent. `OwnerActivity` decides what counts as typing.
 */

function fixture() {
  const ptys = Object.assign(new EventEmitter(), {
    resize: vi.fn(),
    write: vi.fn(),
    snapshot: vi.fn(async () => 'screen'),
    size: vi.fn(() => ({ cols: 100, rows: 30 })),
  });
  const service = Object.assign(new EventEmitter(), {
    get: vi.fn(() => ({})),
    assertLegacyRuntime: vi.fn(),
    expectExit: vi.fn(),
  });
  const authority = new LeaseRegistry();
  const ownerInput = vi.fn<(sessionId: string, data: string, term: string) => void>();
  const gateway = new WsGateway({
    admission: new HostAdmission(),
    authority,
    ptys: ptys as unknown as PtyManager,
    logs: { readTail: vi.fn(() => '') } as unknown as LogStore,
    service: service as unknown as SessionService,
    theme: { set: vi.fn() } as unknown as TerminalTheme,
    ownerInput,
  });
  const socket = () => {
    const ws = { readyState: 1, send: vi.fn(), close: vi.fn() } as unknown as WSContext;
    const connection = gateway.connection();
    const receive = (message: object) =>
      connection.onMessage({ data: JSON.stringify(message) }, ws);
    receive({ t: 'auth', token: authority.create().token, resource: secret() });
    return receive;
  };
  return { ptys, ownerInput, socket };
}

describe('owner input for automatic continue (K13)', () => {
  it('tells automatic continue of input before it is forwarded', async () => {
    const f = fixture();
    const receive = f.socket();
    receive({ t: 'attach', session: 'session-1', term: 'agent', cols: 80, rows: 24 });
    await new Promise((resolve) => setImmediate(resolve));
    f.ownerInput.mockImplementation(() => expect(f.ptys.write).not.toHaveBeenCalled());
    receive({ t: 'stdin', session: 'session-1', term: 'agent', data: 'y' });
    // The terminal it went to, so a typed agent line can start a capture (K23 review).
    expect(f.ownerInput).toHaveBeenCalledWith('session-1', 'y', 'agent');
    expect(f.ptys.write).toHaveBeenCalledWith('session-1', 'agent', 'y');
  });

  it('says nothing for input that is all device replies a second viewer would answer', async () => {
    const f = fixture();
    const first = f.socket();
    first({ t: 'attach', session: 'session-1', term: 'agent', cols: 80, rows: 24 });
    const second = f.socket();
    second({ t: 'attach', session: 'session-1', term: 'agent', cols: 80, rows: 24 });
    await new Promise((resolve) => setImmediate(resolve));
    // The second attacher answers queries: the first one's replies are stripped.
    first({ t: 'stdin', session: 'session-1', term: 'agent', data: '\x1b[12;40R' });
    expect(f.ownerInput).not.toHaveBeenCalled();
  });
});
