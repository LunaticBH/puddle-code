import { describe, expect, it, vi } from 'vitest';
import { buildApp, type AppDeps } from '../../src/http/app.js';
import { LeaseRegistry } from '../../src/security/leases.js';

/**
 * `POST /agent-signal` for prompt hook signals (roadmap chat-mode C21, SPEC §6,
 * PROTOCOL.md). Runtime owners take prompt signals. The daemon's legacy
 * ownership keeps no prompt state, so it answers 404 and never hands the body
 * to a status, turn or lifecycle handler, whatever the nonce.
 */

const NONCE = 'n'.repeat(32);
const REF = '11111111-2222-4333-8444-555555555555';

function daemon() {
  const service = {
    signalAgentStatus: vi.fn(() => true),
    signalAgentTurn: vi.fn(() => true),
    signalAgentLifecycle: vi.fn(async () => true),
  };
  // Route factories only read the dependencies inside their handlers, and this
  // test reaches no handler but the signal route.
  const api = { service, paths: {} } as unknown as NonNullable<AppDeps['api']>;
  const app = buildApp({ version: 'test', authority: new LeaseRegistry(), api });
  const post = (body: unknown) =>
    app.request('/agent-signal', {
      method: 'POST',
      headers: { host: '127.0.0.1:7434', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  return { service, post };
}

describe('POST /agent-signal with a prompt signal', () => {
  it('answers 404 for every prompt event and changes no status, turn or lifecycle', async () => {
    const { service, post } = daemon();
    const signals = [
      {
        nonce: NONCE,
        event: 'prompt_open',
        agent_session_ref: REF,
        tool_name: 'Bash',
        input_sha256: 'a'.repeat(64),
        input_bytes: 20,
        preview_tool: 'Bash',
        preview_command: 'ls',
        fingerprint: 'ls',
      },
      {
        nonce: NONCE,
        event: 'prompt_close',
        agent_session_ref: REF,
        tool_name: 'Bash',
        input_sha256: 'a'.repeat(64),
        reason: 'done',
      },
      { nonce: NONCE, event: 'prompt_notice', agent_session_ref: REF },
    ];
    for (const signal of signals) {
      const response = await post(signal);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: 'not_found' } });
    }
    expect(service.signalAgentStatus).not.toHaveBeenCalled();
    expect(service.signalAgentTurn).not.toHaveBeenCalled();
    expect(service.signalAgentLifecycle).not.toHaveBeenCalled();
  });

  it('still accepts a status signal for the same nonce', async () => {
    const { service, post } = daemon();
    expect((await post({ nonce: NONCE, state: 'working' })).status).toBe(204);
    expect(service.signalAgentStatus).toHaveBeenCalledWith(NONCE, 'working');
  });
});
