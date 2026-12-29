import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { atomicPrivateJson } from '@puddle/shared/node';
import type { AgentAdapter } from '../../../src/agents/adapter.js';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { planPtySpawn } from '../../../src/pty/pty-spawn.js';
import { RuntimeClient } from '../../../src/runtime/transport/client.js';
import { fakeAdapter, fixture, type Fixture } from '../../helpers/daemon-fixtures.js';
import {
  clients,
  fixtureLine,
  launchOwner,
  prepare,
  terminal,
  waitForOwner,
  waitForSnapshot,
} from '../../helpers/runtime-fixture.js';
import { placement } from '../../helpers/runtime-placement.js';

/**
 * Claude Code's agent view stays off in the final environment of the agent
 * both owners start (peer agents X53, D40), whatever value the daemon's own
 * environment, the captured shell values or the launch command give the name.
 * The adapter's variables are the top layer in the independent owner
 * (`runtime/execution/agent.ts`, then `runtime/host.ts` puts the baseline and
 * captured values below the command) and in the legacy owner
 * (`sessions/legacy/owner.ts`, "Adapter env is sacrosanct").
 */

const NAME = 'CLAUDE_CODE_DISABLE_AGENT_VIEW';

const closers: Array<() => void> = [];
afterEach(() => {
  vi.unstubAllEnvs();
  while (closers.length) closers.pop()!();
});

/** The values of the name in `env`, under any spelling on Windows. */
function valuesOf(env: Record<string, string | undefined>) {
  return Object.keys(env)
    .filter((key) => (process.platform === 'win32' ? key.toUpperCase() === NAME : key === NAME))
    .map((key) => env[key]);
}

describe('the independent owner', () => {
  // A resume takes the same final environment as a fresh launch: the adapter's
  // variables stay the top layer whichever arguments start the agent.
  it.each([
    ['a fresh interactive launch', undefined],
    ['a resume', 'agent-view-resume-ref'],
  ])(
    'starts %s with the variable set over the baseline, captured and command values',
    async (_name, resumeRef) => {
      const { home, launch, controller, directory } = prepare('interactive');
      launch.provider = {
        ...launch.provider!,
        id: 'runtime-claude-env-test',
        ...(resumeRef === undefined ? {} : { resume_ref: resumeRef }),
      };
      // The daemon's baseline, under two spellings (one variable on Windows).
      launch.environment = { [NAME]: '0', claude_code_disable_agent_view: '0' };
      // A value the profile's captured shell environment holds.
      launch.capture_env = { enabled: true, values: { [NAME]: '0' } };
      // A value the launch command itself carries.
      launch.main.env = { ...launch.main.env, [NAME]: '0' };
      atomicPrivateJson(join(directory, 'launch.json'), launch);
      const owner = launchOwner(home, launch.identity.runtime_id, 'provider-owner.mjs');
      await waitForOwner(owner, directory);
      const client = await RuntimeClient.open(home, launch, controller.record);
      clients.push(client);
      const term = terminal(client.state);
      await client.request({
        placement: placement(client),
        t: 'input',
        term: 'agent',
        generation: term.generation,
        source: 'human',
        data: fixtureLine(
          `printf 'agent-view-[%s]\\n' "$${NAME}"\n`,
          `console.log('agent-view-[' + process.env.${NAME} + ']')`,
        ),
      });
      await waitForSnapshot(client, term.generation, 'agent-view-[1]');
    },
  );
});

describe('the legacy owner', () => {
  it('spawns the agent with the variable set over the daemon and captured values', async () => {
    const fake = fakeAdapter();
    // The fake keeps its own variables, and gains Claude Code's.
    const adapter: AgentAdapter = {
      ...fake,
      env: (account) => ({ ...fake.env(account), ...claudeCode.env(account) }),
    };
    const f: Fixture = fixture({ adapter });
    closers.push(() => {
      f.service.beginShutdown();
      f.onboarding.dispose();
    });
    // The daemon's own environment and a captured shell value both set it to 0.
    vi.stubEnv(NAME, '0');
    vi.spyOn(f.stores.sessions, 'getEnv').mockReturnValue({
      [NAME]: '0',
      claude_code_disable_agent_view: '0',
    });
    const spawn = vi.spyOn(f.ptys, 'spawn');
    const session = await f.service.create({
      project_id: f.ids.project,
      account_id: f.ids.account,
      separate_branch: false,
      separate_worktree: false,
    });
    try {
      const call = spawn.mock.calls.find(([, term]) => term === 'agent');
      expect(call).toBeDefined();
      const [, , file, args, opts] = call!;
      expect(valuesOf(opts.env ?? {})).toEqual(['1']);
      // PtyManager's composition: the daemon's environment below the options.
      const final = planPtySpawn(file, args, opts.env, {
        base: { ...process.env },
        ...(opts.unsetEnv ? { unset: opts.unsetEnv } : {}),
      });
      expect(valuesOf(final.env)).toEqual(['1']);
    } finally {
      await f.service.kill(session.id);
    }
  });
});
