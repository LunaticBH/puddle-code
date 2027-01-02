import { expect, it, vi } from 'vitest';
import { agentTypeSchema } from '@puddle/shared';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { codex } from '../../src/agents/codex/index.js';
import { geminiCli } from '../../src/agents/gemini-cli/index.js';
import { agentRoutes } from '../../src/http/routes/agents.js';
import { fakeAdapter } from '../helpers/daemon-fixtures.js';

/** `GET /api/agents` carries an adapter's model and effort catalogue (fork 63, chat mode C28). */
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

/**
 * K22 (fork 84): only an agent whose accounts can be copied from an existing
 * folder offers that folder in the add dialog, with its own example. Gemini
 * CLI imports nothing, so it never shows Claude's `~/.claude`.
 */
it('names the import example of an agent that imports, and nothing for one that does not', async () => {
  const routes = agentRoutes({
    adapters: new AdapterRegistry([claudeCode, geminiCli, fakeAdapter()]),
  });
  const agents = agentTypeSchema.array().parse(await (await routes.request('/')).json());
  expect(agents.find((agent) => agent.id === claudeCode.id)!.account_import).toEqual({
    example: '~/.claude',
  });
  expect(agents.find((agent) => agent.id === geminiCli.id)).not.toHaveProperty('account_import');
  // The fake adapter imports but names no usual folder.
  expect(agents.find((agent) => agent.id === 'fake')!.account_import).toEqual({});
});

/**
 * K23 (fork 85): an agent that keeps one sign-in for the computer user says so
 * before the owner names an account, in its adapter's own words. Agents that
 * take several accounts send nothing.
 */
it('names the one-account rule of an agent that has it, and nothing for one that does not', async () => {
  const note = 'This agent keeps one sign-in for this computer user.';
  const routes = agentRoutes({
    adapters: new AdapterRegistry([
      claudeCode,
      { ...fakeAdapter({ id: 'single' }), singleAccountPerHost: { note } },
    ]),
  });
  const agents = agentTypeSchema.array().parse(await (await routes.request('/')).json());
  expect(agents.find((agent) => agent.id === 'single')!.single_account).toEqual({ note });
  expect(agents.find((agent) => agent.id === claudeCode.id)).not.toHaveProperty('single_account');
});

/**
 * K25 review (fork 86): an agent whose adapter may refuse a resume or switch
 * that turns skip-permissions off says so, so the migration dialog waits for
 * the preflight's answer before saying that prompts return. Codex is one.
 */
it('marks an agent whose downgrade the host checks, and nothing for one it does not', async () => {
  const routes = agentRoutes({
    adapters: new AdapterRegistry([
      claudeCode,
      codex,
      { ...fakeAdapter({ id: 'checked' }), promptsRestoreRefusal: async () => null },
    ]),
  });
  const agents = agentTypeSchema.array().parse(await (await routes.request('/')).json());
  expect(agents.find((agent) => agent.id === 'checked')!.skip_downgrade_check).toBe(true);
  expect(agents.find((agent) => agent.id === codex.id)!.skip_downgrade_check).toBe(true);
  expect(agents.find((agent) => agent.id === claudeCode.id)).not.toHaveProperty(
    'skip_downgrade_check',
  );
});

/**
 * The continue preflight minor (fork 95): an adapter that can seed a continued
 * chat project is marked, and listing agents never calls the hook.
 */
it('marks an agent that can continue an archived chat, without calling its seed', async () => {
  const continueSeed = vi.fn(() => ({
    instructions: 'x',
    files: [],
    editPaths: [],
    digest: `sha256:${'0'.repeat(64)}`,
  }));
  const withSeed = { ...fakeAdapter({ id: 'with-seed' }), continueSeed };
  const routes = agentRoutes({ adapters: new AdapterRegistry([withSeed, fakeAdapter()]) });
  const agents = agentTypeSchema.array().parse(await (await routes.request('/')).json());
  expect(agents.find((agent) => agent.id === 'with-seed')!.history_continue).toBe(true);
  expect(agents.find((agent) => agent.id === 'fake')).not.toHaveProperty('history_continue');
  expect(continueSeed).not.toHaveBeenCalled();
});
