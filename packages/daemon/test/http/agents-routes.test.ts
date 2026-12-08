import { expect, it } from 'vitest';
import { agentTypeSchema } from '@puddle/shared';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { agentRoutes } from '../../src/http/routes/agents.js';
import { fakeAdapter } from '../helpers/daemon-fixtures.js';

/** `GET /api/agents` carries an adapter's model and effort catalogue (28.53, chat mode C28). */
it('lists the launch options of an agent that declares them, and none otherwise', async () => {
  const routes = agentRoutes({ adapters: new AdapterRegistry([claudeCode, fakeAdapter()]) });
  const response = await routes.request('/');
  expect(response.status).toBe(200);
  const agents = agentTypeSchema.array().parse(await response.json());
  const claude = agents.find((agent) => agent.id === claudeCode.id)!;
  expect(claude.launch_options).toEqual(claudeCode.launchOptions);
  expect(claude.launch_options?.efforts).toContain('max');
  expect(claude.launch_options?.efforts).not.toContain('ultracode');
  expect(agents.find((agent) => agent.id === 'fake')).not.toHaveProperty('launch_options');
});
