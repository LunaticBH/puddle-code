import { expect, it } from 'vitest';
import { permittedEvent } from '../src/policy.js';

/**
 * Pending prompts (protocol 28.50, roadmap chat-mode C23) are local/SSH only
 * until the reviewed remote package C33. The daemon's profile access already
 * drops `agent-prompt` for remote leases, and the connector drops it again
 * before anything crosses the encrypted channel, while its neighbours pass.
 */
it('never forwards agent-prompt to a remote device', () => {
  const session = crypto.randomUUID();
  const pending_prompt = {
    id: crypto.randomUUID(),
    opened_at: '2026-12-07T10:00:00.000Z',
    kind: 'permission' as const,
    tool_name: 'Bash',
    preview: { tool: 'Bash', command: 'npm run deploy-secret-step' },
  };
  for (const message of [
    { t: 'agent-prompt' as const, session, pending_prompt },
    { t: 'agent-prompt' as const, session, pending_prompt: null },
    { t: 'agent-prompt' as const, session },
  ])
    expect(permittedEvent(message)).toBeNull();
  const status = {
    t: 'status' as const,
    session,
    status: 'waiting_input' as const,
    last_activity_at: null,
  };
  expect(permittedEvent(status)).toBe(status);
  expect(permittedEvent({ t: 'authenticated' })).toEqual({ t: 'authenticated' });
});
