import { providerResumeGuard } from '../../../src/sessions/runtime/provider.js';
import { runtimeTestAdapter } from '../../helpers/runtime-test-adapter.js';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import {
  RUNTIME_PROTOCOL_VERSION,
  runtimeAgentCapabilities,
  runtimeLaunchSchema,
} from '@puddle/shared';
import { HostUpdatePause } from '../../../src/updates/maintenance/pause.js';
import { RuntimeLauncher } from '../../../src/runtime/lifecycle/launcher.js';
import Database from 'better-sqlite3';
import { HostMemoryLedger } from '../../../src/runtime/resources/host/ledger.js';
import { memoryPaths } from '../../../src/runtime/resources/host/storage.js';
import { ProjectStore } from '../../../src/db/stores/projects.js';
import { AccountStore } from '../../../src/db/stores/accounts.js';
import { once } from 'node:events';
import { RuntimeConnections } from '../../../src/runtime/transport/connections.js';
import { retireMissingRuntime } from '../../../src/runtime/ownership/discovery.js';
import { removeRuntimeService } from '../../../src/runtime/lifecycle/supervisor.js';
import {
  acquireRuntimeController,
  readRuntimeJson,
  runtimeDirectory,
} from '../../../src/runtime/ownership/storage.js';
import { readRuntimeShellHooks } from '../../../src/runtime/execution/shell-hooks.js';
import type { CompilationCommandRunner } from '../../../src/compilation/process.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';
import {
  bundleDir,
  launchOwner,
  terminal,
  waitForOwner,
  waitForSnapshot,
} from '../../helpers/runtime-fixture.js';
import { placement } from '../../helpers/runtime-placement.js';
import { runtimeRelease } from '../../helpers/runtime-release.js';

function fixture(run: CompilationCommandRunner, installed = false) {
  const f = runtimeDatabase();
  f.runtimes.finish(f.binding.runtime_id, 'exited', () => {});
  f.controller.release();
  const connections = new RuntimeConnections(
    f.home,
    f.runtimes,
    {
      connected: (id, client) => f.reconciler.attach(id, client),
      missing: (id) => f.reconciler.retire(id),
    },
    // No owner is running yet, so nothing can be writing the memory ledger.
    acquireRuntimeController(f.home),
  );
  const launcher = new RuntimeLauncher(
    {
      ...f,
      connections,
      projects: new ProjectStore(f.db),
      environment: {
        HOME: f.home,
        PATH: '/usr/bin:/bin',
        SURVIVING_BASE: 'original',
        CAPTURED: 'baseline',
      },
    },
    installed
      ? { kind: 'launchd', installed: true, run }
      : {
          kind: 'launchd',
          nodePath: process.execPath,
          entryPath: join(bundleDir, 'puddler.mjs'),
          releasePath: bundleDir,
          build: 'runtime-test',
          run,
        },
  );
  return {
    ...f,
    connections,
    launcher,
    async close() {
      await launcher.close();
      await f.reconciler.close();
      await connections.close();
      f.db.close();
    },
  };
}

it('removes uncommitted launch files when placement validation rejects preparation', async () => {
  const run = vi.fn<CompilationCommandRunner>();
  const f = fixture(run);
  const before = readdirSync(join(f.home, 'runtimes')).sort();
  f.db
    .prepare('UPDATE sessions SET canonical_worktree_path = ? WHERE id = ?')
    .run(join(f.home, 'different-placement'), f.session.id);
  try {
    await expect(f.launcher.launch(f.session.id, () => f.launch.main)).rejects.toThrow(
      'Runtime placement ownership does not match its launch identity',
    );
    expect(run).not.toHaveBeenCalled();
    expect(readdirSync(join(f.home, 'runtimes')).sort()).toEqual(before);
    expect(f.runtimes.ownerOf(f.session.id)).toBeNull();
  } finally {
    await f.close();
  }
});

// Account switching K26.25 (crash row S5): what the launch's guard consumes
// is committed with the prepared binding, so a failure between the two keeps
// a kept continue message and its switch record for the next try.
it('keeps what the launch consumed when preparation fails after it', async () => {
  const run = vi.fn<CompilationCommandRunner>();
  const f = fixture(run);
  f.db
    .prepare('UPDATE sessions SET continue_pending = ?, continue_switch = ? WHERE id = ?')
    .run('Continue.', '{"kept":true}', f.session.id);
  f.db
    .prepare('UPDATE sessions SET canonical_worktree_path = ? WHERE id = ?')
    .run(join(f.home, 'different-placement'), f.session.id);
  const intent = vi.fn(() => {
    expect(f.sessions.takeContinue(f.session.id, 'Continue.')).toBe(true);
  });
  try {
    await expect(
      f.launcher.launch(f.session.id, () => f.launch.main, { beforeIntent: intent }),
    ).rejects.toThrow('Runtime placement ownership does not match its launch identity');
    expect(intent).toHaveBeenCalledTimes(1);
    expect(f.sessions.pendingContinue(f.session.id)).toBe('Continue.');
    expect(f.sessions.switchRecord(f.session.id)).toBe('{"kept":true}');
    expect(f.runtimes.ownerOf(f.session.id)).toBeNull();
  } finally {
    await f.close();
  }
});

it('preserves launch evidence if preparation committed before reporting an error', async () => {
  const run = vi.fn<CompilationCommandRunner>();
  const f = fixture(run);
  const prepare = f.runtimes.prepare.bind(f.runtimes);
  vi.spyOn(f.runtimes, 'prepare').mockImplementation((input) => {
    prepare(input);
    throw new Error('Preparation reply failed');
  });
  try {
    await expect(f.launcher.launch(f.session.id, () => f.launch.main)).rejects.toThrow(
      'Preparation reply failed',
    );
    expect(run).not.toHaveBeenCalled();
    const owner = f.runtimes.ownerOf(f.session.id)!;
    expect(owner.state).toBe('prepared');
    expect(
      readRuntimeJson(join(f.home, 'runtimes', owner.runtime_id, 'launch.json')),
    ).toMatchObject({
      identity: { runtime_id: owner.runtime_id },
    });
  } finally {
    await f.close();
  }
});

it('refuses exhausted host memory before dispatch and retires the unlaunched intent', async () => {
  const run = vi.fn<CompilationCommandRunner>();
  const f = fixture(run);
  const ledger = HostMemoryLedger.openExisting(f.home)!;
  const neighbour = {
    runtime_id: randomUUID(),
    incarnation: randomUUID(),
    launch_id: randomUUID(),
  };
  const admitted = ledger.compareGrant(neighbour, 0, ledger.capacityBytes)!;
  try {
    await expect(f.launcher.launch(f.session.id, () => f.launch.main)).rejects.toMatchObject({
      code: 'runtime_memory_unavailable',
    });
    expect(run).not.toHaveBeenCalled();
    expect(f.runtimes.ownerOf(f.session.id)).toBeNull();
    expect(ledger.readGrant(neighbour)).toEqual(admitted);
  } finally {
    ledger.close();
    await f.close();
  }
});

// Windows: POSIX only. Dispatch goes through the launchd kind, which needs a numeric
// host user; launch-admission.test.ts covers the same ledger wait on Windows.
it.skipIf(process.platform === 'win32')(
  'waits out another owner holding the memory ledger instead of refusing the launch',
  async () => {
    const run = vi.fn<CompilationCommandRunner>(async (command) => {
      const launch = runtimeLaunchSchema.parse(
        readRuntimeJson(join(dirname(command.args[2]!), 'launch.json')),
      );
      const ledger = HostMemoryLedger.openExisting(f.home)!;
      try {
        expect(ledger.readGrant(launch.identity)?.revision).toBe(1);
      } finally {
        ledger.close();
      }
      void f.launcher.close(); // End an intentionally unconfirmed fake dispatch.
      return { exitCode: 0, stdout: '', stderr: '' };
    });
    const f = fixture(run);
    // Another owner's grant write in progress: every other ledger open is SQLITE_BUSY.
    const writer = new Database(memoryPaths(f.home, false)!.database, { timeout: 0 });
    try {
      writer.exec('BEGIN EXCLUSIVE');
      let settled = false;
      const launched = f.launcher.launch(f.session.id, () => f.launch.main);
      launched.then(
        () => (settled = true),
        () => (settled = true),
      );
      // Intent and the first, refused, admission attempt run in one synchronous
      // step: once the placement shows a prepared owner, that attempt has met the
      // held ledger, and the launch is waiting rather than refused.
      await vi.waitFor(
        () => {
          if (!settled) expect(f.runtimes.ownerOf(f.session.id)?.state).toBe('prepared');
        },
        { timeout: 4000, interval: 5 },
      );
      writer.exec('COMMIT');
      await expect(launched).rejects.toMatchObject({ code: 'runtime_launch_unconfirmed' });
      expect(run).toHaveBeenCalledOnce();
    } finally {
      writer.close();
      await f.close();
    }
  },
);

// Windows: POSIX only, for the same launchd-kind reason as the test above;
// launch-admission.test.ts covers the cancelled wait itself on Windows.
it.skipIf(process.platform === 'win32')(
  'stops a contended memory wait at once when the launcher closes, dispatching nothing',
  async () => {
    const run = vi.fn<CompilationCommandRunner>();
    const f = fixture(run);
    const writer = new Database(memoryPaths(f.home, false)!.database, { timeout: 0 });
    try {
      writer.exec('BEGIN EXCLUSIVE');
      const launched = f.launcher.launch(f.session.id, () => f.launch.main);
      launched.catch(() => {});
      await vi.waitFor(() => expect(f.runtimes.ownerOf(f.session.id)?.state).toBe('prepared'), {
        timeout: 4000,
        interval: 5,
      });
      // The ledger stays held: only the close can end the wait early.
      const started = performance.now();
      await f.launcher.close();
      expect(performance.now() - started).toBeLessThan(2000);
      await expect(launched).rejects.toMatchObject({ code: 'host_maintenance' });
      expect(run).not.toHaveBeenCalled();
      writer.exec('COMMIT');
    } finally {
      writer.close();
      await f.close();
    }
  },
);

it('checks the reviewed release and authority before writing replacement intent', async () => {
  const run = vi.fn<CompilationCommandRunner>();
  const f = fixture(run, true);
  const release = runtimeRelease(f.home);
  release.select();
  try {
    const guard = vi.fn(() => {
      throw new Error('Review or authority changed');
    });
    await expect(
      f.launcher.launch(f.session.id, () => f.launch.main, { beforeLaunch: guard }),
    ).rejects.toThrow('Review or authority changed');
    expect(guard).toHaveBeenCalledWith(f.launcher.selectedRelease());
    expect(f.runtimes.ownerOf(f.session.id)).toBeNull();
    expect(run).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});

// K22 review: the pinned release, not the one the caller checked, sets the
// account environment. One without `accountEnv: 1` is refused before intent.
it('refuses an account environment the pinned release cannot set before recording intent', async () => {
  const run = vi.fn<CompilationCommandRunner>();
  const f = fixture(run, true);
  runtimeRelease(f.home).select();
  const before = readdirSync(join(f.home, 'runtimes')).sort();
  const guard = vi.fn();
  const intent = vi.fn();
  try {
    await expect(
      f.launcher.launch(f.session.id, () => f.launch.main, {
        accountEnv: true,
        beforeLaunch: guard,
        beforeIntent: intent,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'account_env_unsupported' });
    expect(f.launcher.accountEnvSupported()).toBe(false);
    expect(guard).not.toHaveBeenCalled();
    expect(intent).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(f.runtimes.ownerOf(f.session.id)).toBeNull();
    expect(readdirSync(join(f.home, 'runtimes')).sort()).toEqual(before);
  } finally {
    await f.close();
  }
});

// K23: an agent added after releases began listing their providers needs a
// pinned release that names it. An older owner has no such adapter.
it('refuses a provider the pinned release does not list before recording intent', async () => {
  const run = vi.fn<CompilationCommandRunner>();
  const f = fixture(run, true);
  runtimeRelease(f.home).select();
  const before = readdirSync(join(f.home, 'runtimes')).sort();
  const guard = vi.fn();
  const intent = vi.fn();
  try {
    await expect(
      f.launcher.launch(f.session.id, () => f.launch.main, {
        listedProvider: 'antigravity',
        beforeLaunch: guard,
        beforeIntent: intent,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'agent_runtime_unsupported' });
    expect(f.launcher.providerListed('antigravity')).toBe(false);
    expect(guard).not.toHaveBeenCalled();
    expect(intent).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(f.runtimes.ownerOf(f.session.id)).toBeNull();
    expect(readdirSync(join(f.home, 'runtimes')).sort()).toEqual(before);
  } finally {
    await f.close();
  }
});

// X3 review: a stored model or effort goes to the owner of the release pinned
// here, not the one the session service checked. If the selector moves in
// between to a release that does not name the agent, its owner would drop the
// choice without an error, so the launch is refused before intent.
it('refuses a model or effort the pinned release does not honour for the agent before recording intent', async () => {
  const run = vi.fn<CompilationCommandRunner>();
  const f = fixture(run, true);
  const protocol = `${RUNTIME_PROTOCOL_VERSION.major}.${RUNTIME_PROTOCOL_VERSION.minor}`;
  const release = (agents: string[]) => {
    const made = runtimeRelease(f.home, '1.2.3', protocol);
    writeFileSync(
      join(made.release, 'RUNTIME_AGENT_CAPABILITIES.json'),
      JSON.stringify({ ...runtimeAgentCapabilities('1.2.3'), launchOptionAgents: agents }),
    );
    return made;
  };
  const provider = (id: string, choice: { model?: string; effort?: string }) => ({
    id,
    config_dir: f.home,
    mode: 'interactive' as const,
    skip_permissions: false,
    ...choice,
  });
  release(['claude-code', 'codex']).select();
  // The session service's check passes against the release selected then.
  expect(f.launcher.launchOptionsSupported('codex')).toBe(true);
  // The selector then moves to a release whose owner passes no Codex choice.
  release(['claude-code']).select();
  const before = readdirSync(join(f.home, 'runtimes')).sort();
  // A launch the check lets through stops at the caller's guard, never dispatching.
  const guard = vi.fn(() => {
    throw new Error('Not refused');
  });
  const intent = vi.fn();
  try {
    for (const choice of [{ model: 'gpt-6-astra' }, { effort: 'high' }])
      await expect(
        f.launcher.launch(f.session.id, () => f.launch.main, {
          provider: provider('codex', choice),
          beforeLaunch: guard,
          beforeIntent: intent,
        }),
      ).rejects.toMatchObject({ status: 409, code: 'launch_options_unsupported' });
    expect(guard).not.toHaveBeenCalled();
    expect(intent).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(f.runtimes.ownerOf(f.session.id)).toBeNull();
    expect(readdirSync(join(f.home, 'runtimes')).sort()).toEqual(before);
    // The pinned release still passes a Claude Code choice, and a Codex launch
    // without one, on to the caller's own guard.
    const stop = vi.fn(() => {
      throw new Error('Guard reached');
    });
    for (const launched of [
      provider('claude-code', { model: 'opus', effort: 'high' }),
      provider('codex', {}),
    ])
      await expect(
        f.launcher.launch(f.session.id, () => f.launch.main, {
          provider: launched,
          beforeLaunch: stop,
        }),
      ).rejects.toThrow('Guard reached');
    expect(stop).toHaveBeenCalledTimes(2);
    expect(run).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});

it('rechecks launch authority after asynchronous memory admission before dispatch', async () => {
  const run = vi.fn<CompilationCommandRunner>();
  const f = fixture(run);
  const guard = vi
    .fn()
    .mockImplementationOnce(() => {})
    .mockImplementation(() => {
      throw new Error('Authority expired during admission');
    });
  try {
    await expect(
      f.launcher.launch(f.session.id, () => f.launch.main, { beforeLaunch: guard }),
    ).rejects.toThrow('Authority expired during admission');
    expect(guard).toHaveBeenCalledTimes(2);
    expect(run).not.toHaveBeenCalled();
    expect(f.runtimes.ownerOf(f.session.id)).toBeNull();
  } finally {
    await f.close();
  }
});

it('refuses native background attachment on an older pinned runtime before recording intent', async () => {
  const run = vi.fn<CompilationCommandRunner>();
  const f = fixture(run, true);
  const release = runtimeRelease(f.home, '1.2.3', '1.0');
  release.select();
  const before = readdirSync(join(f.home, 'runtimes')).sort();
  const authorised = vi.fn();
  const account = new AccountStore(f.db).create({
    profile_id: f.profile.id,
    agent_type: 'runtime-test',
    label: 'fixture',
    config_dir: f.home,
    skip_permissions_default: false,
  });
  try {
    const guard = await providerResumeGuard(
      {
        ...runtimeTestAdapter,
        resumeRuntimeProtocol: async () => ({ major: 1, minor: 1 }),
      },
      account,
      'native-copy',
      authorised,
    );
    await expect(
      f.launcher.launch(f.session.id, () => f.launch.main, { beforeLaunch: guard }),
    ).rejects.toMatchObject({ code: 'runtime_provider_unsupported' });
    expect(authorised).toHaveBeenCalledWith(f.launcher.selectedRelease(), undefined);
    expect(run).not.toHaveBeenCalled();
    expect(f.runtimes.ownerOf(f.session.id)).toBeNull();
    expect(readdirSync(join(f.home, 'runtimes')).sort()).toEqual(before);
    const supporting = { ...f.launcher.selectedRelease(), protocol: { major: 1, minor: 1 } };
    expect(() => guard!(supporting)).not.toThrow();
    guard!(supporting, f.launch.identity);
    expect(authorised).toHaveBeenLastCalledWith(supporting, f.launch.identity);
    const ordinary = await providerResumeGuard(runtimeTestAdapter, account, 'ordinary', authorised);
    expect(ordinary).toBe(authorised);
  } finally {
    await f.close();
  }
});

// Windows: POSIX only. The fixture launches through the launchd kind, a bash shell
// and a symlinked release selector; Windows launches are in windows-daemon.test.ts.
it.skipIf(process.platform === 'win32')(
  'pins the installed build before command construction can change the default',
  async () => {
    const run = vi.fn<CompilationCommandRunner>(async (command) => {
      const directory = dirname(command.args[2]!);
      const record = readRuntimeJson(join(directory, 'supervisor.json')) as {
        node_path: string;
        entry_path: string;
      };
      expect(record.node_path).toBe(join(first.release, 'bin', 'node'));
      expect(record.entry_path).toBe(join(first.release, 'daemon', 'puddler.mjs'));
      expect(f.runtimes.ownerOf(f.session.id)).toMatchObject({
        build: '1.2.3',
        protocol_major: 1,
        protocol_minor: 9,
        release_path: first.release,
      });
      void f.launcher.close(); // End an intentionally unconfirmed fake dispatch.
      return { exitCode: 0, stdout: '', stderr: '' };
    });
    const f = fixture(run, true);
    const first = runtimeRelease(f.home, '1.2.3', '1.9');
    const second = runtimeRelease(f.home, '2.3.4');
    first.select();
    try {
      await expect(
        f.launcher.launch(f.session.id, () => {
          second.select();
          return f.launch.main;
        }),
      ).rejects.toMatchObject({ code: 'runtime_launch_unconfirmed' });
      expect(run).toHaveBeenCalledOnce();
    } finally {
      await f.close();
    }
  },
);

it('refuses an incompatible installed default before preparing intent or dispatching', async () => {
  const run = vi.fn<CompilationCommandRunner>();
  const f = fixture(run, true);
  runtimeRelease(f.home, '2.3.4', '2.0').select();
  const command = vi.fn(() => f.launch.main);
  try {
    await expect(f.launcher.launch(f.session.id, command)).rejects.toThrow('incompatible');
    expect(command).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(f.runtimes.ownerOf(f.session.id)).toBeNull();
  } finally {
    await f.close();
  }
});

// Windows: POSIX only. The fixture launches through the launchd kind, a bash shell
// and a symlinked release selector; Windows launches are in windows-daemon.test.ts.
it.skipIf(process.platform === 'win32')(
  'persists launch intent before one supervisor dispatch and adopts after a lost dispatch reply',
  async () => {
    const run = vi.fn<CompilationCommandRunner>(async (command) => {
      const directory = dirname(command.args[2]!);
      const launch = runtimeLaunchSchema.parse(readRuntimeJson(join(directory, 'launch.json')));
      expect(f.runtimes.get(launch.identity.runtime_id)?.state).toBe('prepared');
      expect(
        retireMissingRuntime(f.home, launch.identity, () => {
          throw new Error('Must not retire active launch');
        }),
      ).toBe('owned');
      expect(await removeRuntimeService(f.home, launch.identity, run)).toBe('owned');
      const owner = launchOwner(f.home, launch.identity.runtime_id);
      await waitForOwner(owner, directory);
      throw new Error('Supervisor acknowledgement lost');
    });
    const f = fixture(run);
    try {
      f.profiles.patchSettings(f.profile.id, { captureSessionEnv: true });
      f.sessions.mergeEnv(f.session.id, { CAPTURED: 'current' }, []);
      await f.launcher.launch(f.session.id, (hooks) => {
        const config = hooks.spawnConfig('/bin/bash', {
          captureEnv: true,
          historyFile: join(f.home, 'history'),
        });
        return {
          file: '/bin/bash',
          args: config.args,
          env: config.env,
          cwd: f.home,
          cols: 90,
          rows: 30,
        };
      });
      expect(run).toHaveBeenCalledTimes(1);
      const owner = f.runtimes.ownerOf(f.session.id)!;
      const client = f.connections.get(owner.runtime_id)!;
      const main = terminal(client.state);
      await client.request({
        t: 'input',
        placement: placement(client),
        term: 'agent',
        generation: main.generation,
        source: 'human',
        data: 'stty -echo; printf "launch-%s-%s\\n" "$SURVIVING_BASE" "$CAPTURED"\n',
      });
      await waitForSnapshot(client, main.generation, 'launch-original-current');
      const directory = runtimeDirectory(f.home, owner.runtime_id);
      const hooks = readRuntimeShellHooks(directory)!;
      expect(hooks.spawnConfig('/bin/bash').args).toEqual([
        '--rcfile',
        join(directory, 'shell-hooks/bash/bashrc.bash'),
      ]);
      expect(readFileSync(join(directory, 'shell-hooks/bash/bashrc.bash'), 'utf8')).toContain(
        'PUDDLE_',
      );
      await expect(f.launcher.launch(f.session.id, () => f.launch.main)).rejects.toMatchObject({
        code: 'runtime_owned',
      });
      expect(run).toHaveBeenCalledTimes(1);
      await client.request({ t: 'stop', placement: placement(client) });
    } finally {
      await f.close();
    }
  },
);

// Windows: POSIX only. The fixture launches through the launchd kind, a bash shell
// and a symlinked release selector; Windows launches are in windows-daemon.test.ts.
it.skipIf(process.platform === 'win32')(
  'leaves an uncertain launch recorded on shutdown without dispatching it again',
  async () => {
    let release!: () => void;
    const run = vi.fn<CompilationCommandRunner>(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ exitCode: 0, stdout: '', stderr: '' });
        }),
    );
    const f = fixture(run);
    try {
      const pending = f.launcher.launch(f.session.id, () => f.launch.main);
      const rejected = expect(pending).rejects.toMatchObject({
        code: 'runtime_launch_unconfirmed',
      });
      await vi.waitFor(() => expect(release).toBeDefined());
      const closing = f.launcher.close();
      release();
      await closing;
      await rejected;
      expect(f.runtimes.ownerOf(f.session.id)?.state).toBe('prepared');
      const owner = f.runtimes.ownerOf(f.session.id)!;
      const directory = runtimeDirectory(f.home, owner.runtime_id);
      rmSync(join(directory, 'shell-hooks'), { recursive: true });
      expect(() => readRuntimeShellHooks(directory)).toThrow(
        'Pinned runtime shell hooks are missing',
      );
      expect(run).toHaveBeenCalledTimes(1);
      await f.connections.connect();
      expect(f.runtimes.ownerOf(f.session.id)).toBeNull();
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      await f.close();
    }
  },
);

// Windows: POSIX only. The fixture launches through the launchd kind, a bash shell
// and a symlinked release selector; Windows launches are in windows-daemon.test.ts.
it.skipIf(process.platform === 'win32')(
  'collects a confirmed provider startup failure without replaying its launch',
  async () => {
    const run = vi.fn<CompilationCommandRunner>(async (command) => {
      const directory = dirname(command.args[2]!);
      const launch = runtimeLaunchSchema.parse(readRuntimeJson(join(directory, 'launch.json')));
      const owner = launchOwner(command.cwd, launch.identity.runtime_id);
      await once(owner.child, 'exit');
      return { exitCode: 0, stdout: '', stderr: '' };
    });
    const f = fixture(run);
    try {
      const account = new AccountStore(f.db).create({
        profile_id: f.profile.id,
        agent_type: 'missing-provider',
        label: 'missing',
        config_dir: f.home,
        skip_permissions_default: false,
      });
      f.db
        .prepare(
          "UPDATE sessions SET kind = 'agent', agent_type = 'missing-provider', account_id = ? WHERE id = ?",
        )
        .run(account.id, f.session.id);
      f.sessions.setAgentSessionRef(f.session.id, f.session.id);
      await expect(
        f.launcher.launch(f.session.id, () => f.launch.main, {
          provider: {
            id: 'missing-provider',
            config_dir: f.home,
            mode: 'interactive',
            skip_permissions: false,
            initial_ref: f.session.id,
          },
        }),
      ).rejects.toMatchObject({ code: 'runtime_launch_failed' });
      expect(run).toHaveBeenCalledTimes(1);
      expect(f.runtimes.selectedOwner(f.session.id)?.state).toBe('failed');
      expect(f.sessions.get(f.session.id).status).toBe('exited');
    } finally {
      await f.close();
    }
  },
);

// Windows: POSIX only. The fixture launches through the launchd kind, a bash shell
// and a symlinked release selector; Windows launches are in windows-daemon.test.ts.
it.skipIf(process.platform === 'win32')(
  'lets an admitted launch finish before pausing runtime observation and resumes without replay',
  async () => {
    let allow!: () => void;
    const waiting = new Promise<void>((resolve) => {
      allow = resolve;
    });
    const run = vi.fn<CompilationCommandRunner>(async (command) => {
      await waiting;
      const directory = dirname(command.args[2]!);
      const launch = runtimeLaunchSchema.parse(readRuntimeJson(join(directory, 'launch.json')));
      const owner = launchOwner(command.cwd, launch.identity.runtime_id);
      await waitForOwner(owner, directory);
      return { exitCode: 0, stdout: '', stderr: '' };
    });
    const f = fixture(run);
    const pause = new HostUpdatePause([[f.launcher], [f.connections], [f.reconciler]]);
    let hold: Awaited<ReturnType<HostUpdatePause['acquire']>> | undefined;
    let pausing: ReturnType<HostUpdatePause['acquire']> | undefined;
    try {
      const launching = f.launcher.launch(f.session.id, () => f.launch.main);
      await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
      pausing = pause.acquire();
      await expect(f.launcher.launch(f.session.id, () => f.launch.main)).rejects.toMatchObject({
        code: 'host_maintenance',
      });
      let drained = false;
      const draining = pausing.then((held) => {
        hold = held;
        drained = true;
      });
      await Promise.resolve();
      expect(drained).toBe(false);
      allow();
      await launching;
      await draining;
      const owner = f.runtimes.ownerOf(f.session.id)!;
      const client = f.connections.get(owner.runtime_id)!;
      const pid = terminal(client.state).pid!;
      process.kill(pid, 0);
      const cursor = f.runtimes.get(owner.runtime_id)!.event_cursor;
      const main = terminal(client.state);
      await client.request({
        t: 'input',
        placement: placement(client),
        term: 'agent',
        generation: main.generation,
        source: 'human',
        data: 'stty -echo; printf "\\033]0;maintenance-title\\007maintenance-live\\n"\n',
      });
      await waitForSnapshot(client, main.generation, 'maintenance-live');
      expect(f.runtimes.get(owner.runtime_id)!.event_cursor).toBe(cursor);
      expect(f.sessions.get(f.session.id).osc_title).not.toBe('maintenance-title');
      hold!.release();
      await vi.waitFor(() =>
        expect(f.sessions.get(f.session.id).osc_title).toBe('maintenance-title'),
      );
      expect(run).toHaveBeenCalledOnce();
      await expect(f.launcher.launch(f.session.id, () => f.launch.main)).rejects.toMatchObject({
        code: 'runtime_owned',
      });
      hold = await pause.acquire();
      await f.launcher.close();
      hold.release();
      await expect(f.launcher.launch(f.session.id, () => f.launch.main)).rejects.toMatchObject({
        code: 'host_maintenance',
      });
      process.kill(pid, 0);
      await client.request({ t: 'stop', placement: placement(client) });
    } finally {
      allow();
      hold?.release();
      if (pausing && !hold)
        await pausing.then(
          (held) => held.release(),
          () => {},
        );
      await f.close();
    }
  },
);
