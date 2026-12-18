import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { runtimeLaunchSchema, type RuntimeLaunch } from '@puddle/shared';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { cliVersion } from '../../src/agents/lifecycle-version.js';
import type { CompilationCommandRunner } from '../../src/compilation/process.js';
import { ProjectStore } from '../../src/db/stores/projects.js';
import { RuntimeAgent } from '../../src/runtime/execution/agent.js';
import { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import { acquireRuntimeController } from '../../src/runtime/ownership/storage.js';
import { RuntimeConnections } from '../../src/runtime/transport/connections.js';
import { HistoryGrants } from '../../src/security/history-grants.js';
import { historySkillEnabled } from '../../src/history/skill-setting.js';
import { writeFakeExecutable } from '../helpers/fake-executable.js';
import { runtimeDatabase } from '../helpers/runtime-database.js';
import { bundleDir, prepare } from '../helpers/runtime-fixture.js';
import { runtimeHistoryTestAdapter, runtimeTestAdapter } from '../helpers/runtime-test-adapter.js';

/**
 * Contract S1 (memory and history M12a, brief section 11): a grant changes no
 * launch. The launch record, the agent's prepared command and the version
 * probe's key are the same with the skill declared and the setting on as
 * without either. Before the code existed this file failed only on the missing
 * export `runtimeHistoryTestAdapter`: a guard, not a test of new behaviour.
 */
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const withoutPerLaunch = (launch: RuntimeLaunch) => {
  const { identity: _identity, secret: _secret, boot_id: _boot, ...rest } = launch;
  return rest;
};

// Windows: skipped, as launcher.test.ts skips every launch that reaches its
// injected dispatch: the fixture launches through the launchd kind, which has
// no Windows path. The agent and probe checks below run on every system.
it.skipIf(process.platform === 'win32')(
  'writes the same launch record with the setting off and with a listening grant store and the setting on',
  async () => {
    const records: RuntimeLaunch[] = [];
    const errors: string[] = [];
    const refused = (error: unknown) =>
      errors.push(String((error as { code?: string }).code ?? error));
    const run = vi.fn<CompilationCommandRunner>(async (command) => {
      const launch = runtimeLaunchSchema.parse(
        JSON.parse(readFileSync(join(dirname(command.args[2]!), 'launch.json'), 'utf8')),
      );
      records.push(launch);
      // Dispatch nothing: no owner starts, and the launch is refused.
      return { exitCode: 1, stdout: '', stderr: '' };
    });
    // The reconciler needs the sink before the store, which needs the fixture's stores.
    const late: { grants?: HistoryGrants } = {};
    const sink = {
      attached: (id: string) => late.grants?.attached(id),
      retired: (id: string) => late.grants?.retired(id),
    };
    const f = runtimeDatabase('interactive', 'runtime-test', { historyGrants: sink });
    const grants = new HistoryGrants({
      home: f.home,
      runtimes: f.runtimes,
      declaresHistorySkill: (id) =>
        id === runtimeHistoryTestAdapter.id &&
        runtimeHistoryTestAdapter.declaresHistorySkill === true,
      enabled: (id) => historySkillEnabled(f.profiles, id),
    });
    late.grants = grants;
    grants.listening(40_123);
    f.runtimes.finish(f.binding.runtime_id, 'exited', () => {});
    f.controller.release();
    const connections = new RuntimeConnections(
      f.home,
      f.runtimes,
      {
        connected: (id, client) => f.reconciler.attach(id, client),
        missing: (id) => f.reconciler.retire(id),
      },
      acquireRuntimeController(f.home),
    );
    const launcher = new RuntimeLauncher(
      {
        ...f,
        connections,
        projects: new ProjectStore(f.db),
        environment: { HOME: f.home, PATH: '/usr/bin:/bin' },
      },
      {
        kind: 'launchd',
        nodePath: process.execPath,
        entryPath: join(bundleDir, 'puddler.mjs'),
        releasePath: bundleDir,
        build: 'runtime-test',
        run,
      },
    );
    const provider = {
      id: 'runtime-test',
      config_dir: f.home,
      mode: 'interactive' as const,
      skip_permissions: false,
    };
    try {
      f.profiles.patchSettings(f.profile.id, { historySkill: false });
      await launcher.launch(f.session.id, () => f.launch.main, { provider }).catch(refused);
      f.profiles.patchSettings(f.profile.id, { historySkill: true });
      await grants.settingChanged(f.profile.id, true);
      // A second placement of the same project and account: the first launch's
      // unconfirmed owner still holds the first one.
      const other = f.sessions.create({ ...f.session, id: randomUUID() });
      await launcher.launch(other.id, () => f.launch.main, { provider }).catch(refused);
      // The refused dispatch leaves each launch unconfirmed; no owner starts.
      expect(errors).toEqual(['runtime_launch_unconfirmed', 'runtime_launch_unconfirmed']);
      expect(run).toHaveBeenCalledTimes(2);
      expect(records).toHaveLength(2);
      expect(records[0]!.identity.runtime_id).not.toBe(records[1]!.identity.runtime_id);
      expect(withoutPerLaunch(records[1]!)).toEqual(withoutPerLaunch(records[0]!));
      for (const record of records) {
        const keys = Object.keys({ ...record.environment, ...record.main.env });
        expect(keys.filter((key) => key.toUpperCase().includes('HISTORY'))).toEqual([]);
      }
    } finally {
      await launcher.close();
      await f.reconciler.close();
      await connections.close();
      await grants.close();
      f.db.close();
    }
  },
);

/** Each adapter prepares a runtime of the same home, so only per-runtime values differ. */
async function preparedEnvironment(
  { home, launch }: Pick<ReturnType<typeof prepare>, 'home' | 'launch'>,
  adapter: AgentAdapter,
): Promise<Record<string, string>> {
  const agent = new RuntimeAgent(home, launch, adapter, {
    writeInput: vi.fn(),
    lifecycle: vi.fn(),
    collision: vi.fn(),
    state: vi.fn(),
  });
  try {
    return (await agent.prepare()).env;
  } finally {
    await agent.close();
  }
}

it('prepares the agent with the same variables, and the version probe with the same key, whichever adapter', async () => {
  const runtime = prepare('interactive');
  // A second runtime in the same home: helper assets are pinned once per runtime.
  const second = {
    home: runtime.home,
    launch: {
      ...runtime.launch,
      identity: {
        ...runtime.launch.identity,
        runtime_id: randomUUID(),
        incarnation: randomUUID(),
        launch_id: randomUUID(),
      },
    },
  };
  const plain = await preparedEnvironment(runtime, runtimeTestAdapter);
  const declaring = await preparedEnvironment(second, runtimeHistoryTestAdapter);
  expect(Object.keys(declaring).sort()).toEqual(Object.keys(plain).sort());
  expect(Object.keys(declaring).filter((key) => key.toUpperCase().includes('HISTORY'))).toEqual([]);
  // The helper folder every launch already has; its parent is where the route file goes.
  expect(declaring['PUDDLE_AGENT_HELPER_DIR']).toMatch(/[\\/]helpers$/);

  const directory = mkdtempSync(join(tmpdir(), 'puddle-history-probe-'));
  directories.push(directory);
  const count = join(directory, 'calls');
  const binary =
    process.platform === 'win32'
      ? writeFakeExecutable(
          directory,
          'fixture-agent',
          "import { appendFileSync } from 'node:fs';\n" +
            `appendFileSync(${JSON.stringify(count)}, 'x');\n` +
            "process.stdout.write('agent 1.2.3\\n');\n",
        )
      : (() => {
          const file = join(directory, 'fixture-agent');
          writeFileSync(file, `#!/bin/sh\nprintf x >> '${count}'\nprintf 'agent 1.2.3\\n'\n`, {
            mode: 0o700,
          });
          return file;
        })();
  const path =
    process.platform === 'win32'
      ? [directory, dirname(process.execPath)].join(delimiter)
      : directory;
  // Helper folders, signal address and nonce differ per runtime; the probe key leaves them out.
  const probe = (environment: Record<string, string>) =>
    cliVersion(binary, ['--version'], { ...environment, PATH: path });
  expect(await probe(plain)).toEqual([1, 2, 3]);
  expect(await probe(declaring)).toEqual([1, 2, 3]);
  expect(readFileSync(count, 'utf8')).toBe('x');
});
