import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { ipcProof } from '../../src/node/security.js';
import {
  insideSshSession,
  isHomeSupervisor,
  startWindowsSupervisor,
  stopWindowsSupervisor,
  SupervisorStartError,
  testSupervision,
  type StartSupervisorOptions,
} from '../../src/node/windows-supervisor-start.js';
import {
  canonicalWindowsHome,
  FORK_ERA_TASK_MESSAGE,
  inspectSupervisorTask,
  isForkEraSupervisorAction,
  registerSupervisorTask,
  supervisorCommandLine,
  supervisorPaths,
  supervisorTaskAction,
  supervisorTaskDefinition,
  supervisorTaskName,
  SUPERVISOR_TASK_SCRIPTS,
  unschedulableHome,
} from '../../src/node/windows-supervisor-task.js';
import type { SupervisorAnswer } from '../../src/node/windows-supervision.js';
import {
  runWindowsPowerShell,
  WindowsProcessCreateError,
  windowsTaskXml,
  type PowerShellRunner,
} from '../../src/node/windows-tasks.js';
import type { WindowsProcess } from '../../src/node/windows-process-table.js';

/**
 * Starting and stopping the resident Windows supervisor (stage 4 plan,
 * S4-8) on any OS: Task Scheduler and WMI answer through a recorded fake
 * PowerShellRunner, the supervisor pipe through a scripted request, and a
 * detached child through a stand-in spawn. No task is registered or
 * started, nothing goes through WMI and no process is started.
 */

const SID = 'S-1-5-21-2084319783-4192790293-3383329085-1001';
/** A Windows home that does not exist, so its canonical spelling is its resolved one on any OS. */
const WIN_HOME = 'C:\\Users\\a b\\.puddle';

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});
function realHome(prefix = 'puddle-supervisor-start-'): string {
  const home = mkdtempSync(join(tmpdir(), prefix));
  homes.push(home);
  return home;
}

function fakePowerShell(reply: (script: string, env: Readonly<Record<string, string>>) => object) {
  const calls: Array<{ script: string; env: Readonly<Record<string, string>> }> = [];
  const runner: PowerShellRunner = async (script, env) => {
    calls.push({ script, env });
    return { code: 0, stdout: `${JSON.stringify(reply(script, env))}\r\n`, stderr: '' };
  };
  return { runner, calls };
}

const proven: SupervisorAnswer = {
  kind: 'proven',
  reply: {
    t: 'supervisor',
    v: 1,
    proof: 'a'.repeat(64),
    pid: 4242,
    created_at_ms: 1,
    stopping: false,
    contained: false,
  },
};

describe('the task and its action', () => {
  it('names one task per home from the ipc-key, whatever the spelling', () => {
    const home = realHome();
    const name = supervisorTaskName(home);
    expect(name).toMatch(/^Puddle [0-9a-f]{16}$/);
    expect(supervisorTaskName(home)).toBe(name);
    expect(name).toBe(
      `Puddle ${ipcProof(home, 'scheduled-task', canonicalWindowsHome(home).toLowerCase()).slice(0, 16)}`,
    );
    expect(supervisorTaskName(realHome())).not.toBe(name);
  });

  it('refuses homes Task Scheduler would expand or split', () => {
    expect(unschedulableHome(WIN_HOME)).toBeUndefined();
    for (const home of ['C:\\100%\\.puddle', 'C:\\a"b', 'C:\\a\tb', 'C:\\a\u007fb'])
      expect(unschedulableHome(home)).toMatch(/Task Scheduler cannot start Puddle/);
  });

  it('runs the windowless launcher on the supervisor through the current junction', () => {
    expect(supervisorPaths(WIN_HOME)).toEqual({
      launcher: 'C:\\Users\\a b\\.puddle\\bin\\current\\bin\\puddle-hidden.exe',
      node: 'C:\\Users\\a b\\.puddle\\bin\\current\\bin\\node.exe',
      script: 'C:\\Users\\a b\\.puddle\\bin\\current\\daemon\\windows-supervisor.mjs',
    });
    expect(supervisorTaskAction(WIN_HOME)).toEqual({
      command: 'C:\\Users\\a b\\.puddle\\bin\\current\\bin\\puddle-hidden.exe',
      arguments:
        '"C:\\Users\\a b\\.puddle\\bin\\current\\bin\\node.exe" ' +
        '"C:\\Users\\a b\\.puddle\\bin\\current\\daemon\\windows-supervisor.mjs" ' +
        '--home "C:\\Users\\a b\\.puddle"',
    });
    expect(supervisorCommandLine(WIN_HOME)).toBe(
      '"C:\\Users\\a b\\.puddle\\bin\\current\\bin\\puddle-hidden.exe" ' +
        supervisorTaskAction(WIN_HOME).arguments,
    );
  });

  it('defines a logon task with an interactive token, least privilege and no time limit', () => {
    const definition = supervisorTaskDefinition(WIN_HOME, SID, 'C:\\Users\\a b');
    expect(definition).toMatchObject({
      userSid: SID,
      priority: 4,
      workingDirectory: 'C:\\Users\\a b',
      ...supervisorTaskAction(WIN_HOME),
    });
    const xml = windowsTaskXml('Puddle 0123456789abcdef', definition);
    for (const line of [
      `<UserId>${SID}</UserId>`,
      '<LogonType>InteractiveToken</LogonType>',
      '<RunLevel>LeastPrivilege</RunLevel>',
      '<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
      '<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>',
      '<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
      '<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
      '<Priority>4</Priority>',
      '<LogonTrigger>',
    ])
      expect(xml).toContain(line);
  });

  it('recognises fork-era actions only', () => {
    expect(isForkEraSupervisorAction(supervisorTaskAction(WIN_HOME))).toBe(false);
    expect(
      isForkEraSupervisorAction({
        command: 'C:\\h\\bin\\current\\bin\\puddle-hidden.exe',
        arguments:
          '"C:\\h\\bin\\current\\bin\\node.exe" "C:\\h\\bin\\current\\daemon\\supervisor.mjs" --home "C:\\h"',
      }),
    ).toBe(true);
    expect(
      isForkEraSupervisorAction({
        command: 'C:\\h\\bin\\current\\bin\\node.exe',
        arguments: 'C:/h/bin/current/daemon/puddled.mjs',
      }),
    ).toBe(true);
  });
});

describe('registration', () => {
  /** Task Scheduler as a fake: `existing` is what the inspection reports. */
  function scheduler(existing: object) {
    return fakePowerShell((script, env) =>
      script === SUPERVISOR_TASK_SCRIPTS.inspect
        ? { error: '', ...existing }
        : 'PUDDLE_TASK_XML' in env
          ? { registered: true, disabled: false, error: '' }
          : {},
    );
  }

  it('registers an absent task with the home action, and refreshes its own exact one', async () => {
    const home = realHome();
    const action = supervisorTaskAction(home);
    for (const existing of [
      { state: 'absent' },
      {
        state: 'Ready',
        own: true,
        actions: 1,
        execute: action.command,
        arguments: action.arguments,
      },
    ]) {
      const { runner, calls } = scheduler(existing);
      const result = await registerSupervisorTask(home, {
        powershell: runner,
        userSid: SID,
        workingDirectory: 'C:\\Users\\a',
      });
      expect(result).toEqual({ registered: true, disabled: false });
      expect(calls).toHaveLength(2);
      expect(calls[0]!.env).toEqual({ PUDDLE_TASK_NAME: supervisorTaskName(home) });
      const register = calls[1]!.env;
      expect(register.PUDDLE_TASK_NAME).toBe(supervisorTaskName(home));
      expect(register.PUDDLE_TASK_COMMAND).toBe(action.command);
      expect(register.PUDDLE_TASK_ARGUMENTS).toBe(action.arguments);
      expect(register.PUDDLE_TASK_XML).toBe(
        windowsTaskXml(
          supervisorTaskName(home),
          supervisorTaskDefinition(home, SID, 'C:\\Users\\a'),
        ),
      );
      expect(register.PUDDLE_TASK_START).toBe('0');
    }
  });

  it('refuses another account’s task, a fork-era action and any other action, unchanged', async () => {
    const home = realHome();
    const cases: Array<[object, string]> = [
      [{ state: 'Ready', own: false, actions: 1, execute: 'x', arguments: '' }, 'foreign'],
      [
        {
          state: 'Ready',
          own: true,
          actions: 1,
          execute: 'C:\\h\\bin\\current\\bin\\puddle-hidden.exe',
          arguments:
            '"C:\\h\\node.exe" "C:\\h\\bin\\current\\daemon\\supervisor.mjs" --home "C:\\h"',
        },
        'fork-era',
      ],
      [
        { state: 'Ready', own: true, actions: 1, execute: 'C:\\evil.exe', arguments: '' },
        'other-action',
      ],
      [
        {
          state: 'Ready',
          own: true,
          actions: 2,
          execute: supervisorTaskAction(home).command,
          arguments: supervisorTaskAction(home).arguments,
        },
        'other-action',
      ],
    ];
    for (const [existing, refused] of cases) {
      const { runner, calls } = scheduler(existing);
      const result = await registerSupervisorTask(home, { powershell: runner, userSid: SID });
      expect(result).toMatchObject({ registered: false, refused });
      expect(calls).toHaveLength(1);
      if (refused === 'fork-era') expect(result.error).toBe(FORK_ERA_TASK_MESSAGE);
    }
  });

  it('asks nothing for a home Task Scheduler cannot start, and reports an unreadable scheduler', async () => {
    const home = realHome('puddle-100%-');
    const { runner, calls } = scheduler({ state: 'absent' });
    expect(await registerSupervisorTask(home, { powershell: runner, userSid: SID })).toMatchObject({
      registered: false,
      refused: 'unschedulable',
    });
    expect(calls).toHaveLength(0);
    const broken: PowerShellRunner = async () => ({ code: 1, stdout: '', stderr: 'denied' });
    expect(await registerSupervisorTask(realHome(), { powershell: broken, userSid: SID })).toEqual({
      registered: false,
      disabled: false,
      error: 'Windows PowerShell could not run (denied)',
    });
  });

  it('reads a task as absent, own or foreign', async () => {
    const home = realHome();
    const read = (report: object) =>
      inspectSupervisorTask(home, { powershell: fakePowerShell(() => report).runner });
    expect(await read({ state: 'absent', error: '' })).toEqual({ state: 'absent' });
    expect(
      await read({
        state: 'Ready',
        own: true,
        actions: 1,
        execute: 'a',
        arguments: 'b',
        error: '',
      }),
    ).toEqual({ state: 'own', actions: 1, action: { command: 'a', arguments: 'b' } });
    expect(await read({ state: 'Ready', own: false, actions: 0, error: '' })).toMatchObject({
      state: 'foreign',
    });
    await expect(read({ state: 'absent', error: 'Access is denied' })).rejects.toThrow(
      'Task Scheduler could not be read (Access is denied)',
    );
  });
});

describe('the test seam', () => {
  it('is honoured only for a home inside the temporary directory', () => {
    const temp = realHome('puddle-seam-temp-');
    const inside = join(temp, 'not-yet', 'home');
    expect(testSupervision({ PUDDLE_TEST_WINDOWS_SUPERVISION: 'session' }, inside, temp)).toBe(
      'session',
    );
    expect(testSupervision({ PUDDLE_TEST_WINDOWS_SUPERVISION: 'wmi' }, inside, temp)).toBe('wmi');
    expect(testSupervision({ PUDDLE_TEST_WINDOWS_SUPERVISION: 'task' }, inside, temp)).toBe(
      undefined,
    );
    expect(testSupervision({}, inside, temp)).toBe(undefined);
    expect(testSupervision({ PUDDLE_TEST_WINDOWS_SUPERVISION: 'session' }, realHome(), temp)).toBe(
      undefined,
    );
    expect(testSupervision({ PUDDLE_TEST_WINDOWS_SUPERVISION: 'session' }, temp, temp)).toBe(
      undefined,
    );
  });

  it('tells an SSH session', () => {
    expect(insideSshSession({}, 'win32')).toBe(false);
    expect(insideSshSession({ ssh_connection: '1 2 3 4' }, 'win32')).toBe(true);
    expect(insideSshSession({ SSH_CLIENT: '1 2 3' }, 'linux')).toBe(true);
  });
});

describe('the start order', () => {
  interface Scenario {
    /** The supervisor pipe's answer before any start. */
    before?: SupervisorAnswer['kind'];
    /** The way after which the supervisor answers. */
    upAfter?: 'task' | 'process' | 'detached' | 'never';
    /** The task script's report; null: PowerShell reports nothing. */
    task?: object | null;
    /**
     * WMI: refused (Win32_Process.Create returned a failure), lost (PowerShell
     * reported nothing) or thrown (PowerShell reported an exception from the call).
     */
    wmi?: 'refused' | 'lost' | 'thrown';
    spawnError?: boolean;
  }

  function run(
    scenario: Scenario,
    options: Partial<StartSupervisorOptions> = {},
    home = realHome(),
  ) {
    let started: string | undefined;
    const events: string[] = [];
    const request = async (): Promise<SupervisorAnswer> => {
      if (started !== undefined) return scenario.upAfter === started ? proven : { kind: 'absent' };
      return scenario.before === 'proven'
        ? proven
        : ({ kind: scenario.before ?? 'absent' } as SupervisorAnswer);
    };
    const runner: PowerShellRunner = async (_script, env) => {
      if ('PUDDLE_PROCESS_COMMAND' in env) throw new Error('WMI goes through createProcess here');
      events.push(`task ${env.PUDDLE_TASK_NAME}`);
      if (scenario.task === null) return { code: 1, stdout: '', stderr: 'timed out' };
      // By default a task that is not registered: Start-ScheduledTask is never called.
      const reply = scenario.task ?? { ran: false, state: 'absent', error: '' };
      if ((reply as { ran?: boolean }).ran) started = 'task';
      return { code: 0, stdout: JSON.stringify(reply), stderr: '' };
    };
    const createProcess = async (commandLine: string, directory: string) => {
      events.push(`wmi ${commandLine} in ${directory}`);
      if (scenario.wmi === 'lost') throw new Error('Windows PowerShell could not run (timeout)');
      if (scenario.wmi === 'refused')
        throw new WindowsProcessCreateError(
          'WMI could not create the process (Win32_Process.Create returned 2)',
          true,
        );
      if (scenario.wmi === 'thrown')
        throw new WindowsProcessCreateError(
          'WMI could not create the process (The WS-Management service cannot process the request)',
          false,
        );
      started = 'process';
      return 77;
    };
    const spawnDetached = (file: string, args: readonly string[], spawnOptions: object) => {
      events.push(`spawn ${file} ${args.join(' ')} ${JSON.stringify(spawnOptions)}`);
      const child = new EventEmitter() as ChildProcess & { unref(): void };
      child.unref = () => {};
      setImmediate(() => {
        if (scenario.spawnError) child.emit('error', new Error('ENOENT'));
        else {
          started = 'detached';
          child.emit('spawn');
        }
      });
      return child;
    };
    let clock = 0;
    const outcome = startWindowsSupervisor(home, {
      marker: 'task',
      powershell: runner,
      request,
      createProcess,
      spawnDetached: spawnDetached as never,
      env: {},
      workingDirectory: 'C:\\Users\\a b',
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      waitMs: 1000,
      ...options,
    });
    return { outcome, events, home };
  }

  it('leaves a running supervisor alone and refuses a foreign or silent pipe', async () => {
    const running = run({ before: 'proven' });
    expect(await running.outcome).toBe('running');
    expect(running.events).toEqual([]);
    for (const before of ['foreign', 'unavailable'] as const) {
      const held = run({ before });
      await expect(held.outcome).rejects.toMatchObject({ reason: before });
      expect(held.events).toEqual([]);
    }
  });

  it('starts the task first, and WMI only when the task did not run', async () => {
    const task = run({ task: { ran: true, state: 'running', error: '' }, upAfter: 'task' });
    expect(await task.outcome).toBe('task');
    expect(task.events).toEqual([`task ${supervisorTaskName(task.home)}`]);
    // A run refused for lack of a desktop session counts as not run.
    const wmi = run({
      task: {
        ran: false,
        invoked: true,
        runRefused: true,
        state: 'ready',
        lastResult: 0x800710e0,
        error: '',
      },
      upAfter: 'process',
    });
    expect(await wmi.outcome).toBe('process');
    expect(wmi.events).toEqual([
      `task ${supervisorTaskName(wmi.home)}`,
      `wmi ${supervisorCommandLine(wmi.home)} in C:\\Users\\a b`,
    ]);
    // WMI always starts the windowless launcher, never node.exe.
    expect(wmi.events[1]).toMatch(/^wmi "[^"]*\\bin\\current\\bin\\puddle-hidden\.exe" /);
  });

  it('falls through to WMI only after a start that definitely did not run the task', async () => {
    // Start-ScheduledTask never called: not registered, disabled, another account's.
    for (const task of [
      { ran: false, state: 'absent', error: '' },
      { ran: false, state: 'Disabled', error: '' },
      {
        ran: false,
        state: 'Ready',
        error: 'a scheduled task of this name runs as another account',
      },
    ]) {
      const wmi = run({ task, upAfter: 'process' });
      expect(await wmi.outcome).toBe('process');
      expect(wmi.events).toHaveLength(2);
    }
    // Started, but no run and no refusal by the deadline, or a read after the start threw.
    for (const task of [
      { ran: false, invoked: true, state: 'Ready', error: '' },
      { ran: false, invoked: true, state: 'Queued', error: '' },
      { ran: false, invoked: true, state: 'Running', error: '' },
      { ran: false, invoked: true, state: 'Ready', lastResult: 0, error: '' },
      { ran: false, invoked: true, state: 'Ready', error: 'The RPC server is unavailable.' },
    ]) {
      const uncertain = run({ task, upAfter: 'process' }, { detached: true });
      await expect(uncertain.outcome).rejects.toMatchObject({ reason: 'uncertain' });
      expect(uncertain.events).toHaveLength(1);
    }
  });

  it('skips the task for a detached marker and for a home Task Scheduler cannot start', async () => {
    const detached = run({ upAfter: 'process' }, { marker: 'detached' });
    expect(await detached.outcome).toBe('process');
    expect(detached.events).toEqual([expect.stringMatching(/^wmi /)]);
    const percent = run({ upAfter: 'process' }, {}, realHome('puddle-100%-'));
    expect(await percent.outcome).toBe('process');
    expect(percent.events).toEqual([expect.stringMatching(/^wmi /)]);
  });

  it('never tries another way after an uncertain one', async () => {
    const taskLost = run({ task: null, upAfter: 'process' });
    await expect(taskLost.outcome).rejects.toMatchObject({ reason: 'uncertain' });
    expect(taskLost.events).toHaveLength(1);
    const taskSilent = run({ task: { ran: true, state: 'running', error: '' }, upAfter: 'never' });
    await expect(taskSilent.outcome).rejects.toMatchObject({ reason: 'uncertain' });
    expect(taskSilent.events).toHaveLength(1);
    const wmiLost = run({ wmi: 'lost', upAfter: 'detached' }, { detached: true });
    await expect(wmiLost.outcome).rejects.toMatchObject({ reason: 'uncertain' });
    expect(wmiLost.events).toHaveLength(2);
    // An exception from the call, or a bare failure without the refusal mark, may
    // have created the process: no detached child is started beside it.
    const wmiThrown = run({ wmi: 'thrown', upAfter: 'detached' }, { detached: true });
    await expect(wmiThrown.outcome).rejects.toMatchObject({ reason: 'uncertain' });
    expect(wmiThrown.events).toHaveLength(2);
    expect(wmiThrown.events[1]).toMatch(/^wmi /);
    const wmiUnmarked = run(
      { upAfter: 'detached' },
      {
        detached: true,
        createProcess: async () => {
          throw new Error('WMI could not create the process (Win32_Process.Create returned 2)');
        },
      },
    );
    await expect(wmiUnmarked.outcome).rejects.toMatchObject({ reason: 'uncertain' });
    expect(wmiUnmarked.events).toHaveLength(1);
    const wmiSilent = run({ upAfter: 'never' }, { detached: true });
    await expect(wmiSilent.outcome).rejects.toMatchObject({ reason: 'uncertain' });
    expect(wmiSilent.events).toHaveLength(2);
  });

  it('starts a detached hidden child last, locally only and never inside SSH', async () => {
    const detached = run({ wmi: 'refused', upAfter: 'detached' }, { detached: true });
    expect(await detached.outcome).toBe('detached');
    expect(detached.events).toHaveLength(3);
    const { node, script } = supervisorPaths(detached.home);
    const spawned = detached.events[2]!;
    expect(spawned.startsWith(`spawn ${node} ${script} --home `)).toBe(true);
    expect(spawned).toContain('"detached":true');
    expect(spawned).toContain('"windowsHide":true');
    expect(spawned).toContain('"stdio":"ignore"');
    for (const options of [{}, { detached: true, env: { SSH_CONNECTION: '1 2 3 4' } }]) {
      const refused = run({ wmi: 'refused', upAfter: 'detached' }, options);
      await expect(refused.outcome).rejects.toMatchObject({ reason: 'unstartable' });
      expect(refused.events).toHaveLength(2);
    }
    const failed = run({ wmi: 'refused', spawnError: true }, { detached: true });
    await expect(failed.outcome).rejects.toBeInstanceOf(SupervisorStartError);
  });

  it('refuses the task and WMI without asking under the session seam, then starts a child', async () => {
    const temp = realHome('puddle-seam-');
    const home = join(temp, 'home');
    mkdirSync(home, { mode: 0o700 });
    let up = false;
    const events: string[] = [];
    const outcome = await startWindowsSupervisor(home, {
      marker: 'task',
      temp,
      env: { PUDDLE_TEST_WINDOWS_SUPERVISION: 'session' },
      request: async () => (up ? proven : { kind: 'absent' }),
      spawnDetached: ((file: string) => {
        events.push(file);
        const child = new EventEmitter() as ChildProcess & { unref(): void };
        child.unref = () => {};
        setImmediate(() => {
          up = true;
          child.emit('spawn');
        });
        return child;
      }) as never,
      now: () => 0,
      sleep: async () => {},
    });
    expect(outcome).toBe('detached');
    expect(events).toEqual([supervisorPaths(home).node]);
  });
});

describe('the home supervisor’s identity and its stop', () => {
  const entry = (pid: number, commandLine: string | null, command = 'node'): WindowsProcess => ({
    pid,
    ppid: 1,
    name: `${command}.exe`,
    command,
    commandLine,
    createdAtMs: 1,
  });
  const current = 'C:\\Users\\a b\\.puddle\\bin\\current';
  const mine = entry(
    10,
    `"${current}\\bin\\node.exe" "${current}\\daemon\\windows-supervisor.mjs" --home "C:\\Users\\a b\\.puddle"`,
  );
  const detachedChild = entry(
    11,
    `"${current}\\bin\\node.exe" "${current}\\daemon\\windows-supervisor.mjs" --home "C:\\Users\\a b\\.puddle"`.toUpperCase(),
  );
  const others = [
    entry(20, mine.commandLine!.replace(/a b\\\.puddle"$/, 'other"')),
    entry(21, `"${current}\\bin\\node.exe" "${current}\\daemon\\puddled.mjs"`),
    entry(22, mine.commandLine, 'puddle-hidden'),
    entry(23, null),
    entry(
      24,
      mine.commandLine!.replace(
        '--home "C:\\Users\\a b\\.puddle"',
        '--home "C:\\Users\\a b\\.puddle\\x"',
      ),
    ),
  ];

  it('is node.exe on this home’s windows-supervisor.mjs only', () => {
    expect(isHomeSupervisor(mine, WIN_HOME)).toBe(true);
    expect(isHomeSupervisor(detachedChild, WIN_HOME)).toBe(true);
    for (const other of others) expect(isHomeSupervisor(other, WIN_HOME)).toBe(false);
  });

  function stopper(
    answers: SupervisorAnswer['kind'][],
    table: WindowsProcess[],
    stays = new Set<number>(),
  ) {
    const killed: number[] = [];
    const living = new Set(table.map(({ pid }) => pid));
    let asked = 0;
    let clock = 0;
    const result = stopWindowsSupervisor(WIN_HOME, {
      request: async (_home, t) => {
        if (t === 'shutdown') {
          const kind = answers[asked++] ?? 'absent';
          if (kind === 'proven')
            for (const pid of [4242, ...living]) if (!stays.has(pid)) living.delete(pid);
          return kind === 'proven' ? proven : ({ kind } as SupervisorAnswer);
        }
        return {
          kind: [...living].some((pid) =>
            table.find((p) => p.pid === pid && isHomeSupervisor(p, WIN_HOME)),
          )
            ? 'unavailable'
            : 'absent',
        };
      },
      list: async () => table.filter(({ pid }) => living.has(pid)),
      alive: (pid) => living.has(pid),
      kill: (pid) => {
        killed.push(pid);
        living.delete(pid);
      },
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    return { result, killed };
  }

  it('asks first, and ends by pid only what its command line names', async () => {
    const asked = stopper(['proven'], [mine, ...others]);
    expect(await asked.result).toBe('stopped');
    expect(asked.killed).toEqual([]);
    const stuck = stopper(['proven'], [mine, ...others], new Set([10]));
    expect(await stuck.result).toBe('stopped');
    expect(stuck.killed).toEqual([10]);
    const silent = stopper(['unavailable'], [mine, ...others], new Set([10]));
    expect(await silent.result).toBe('stopped');
    expect(silent.killed).toEqual([10]);
    const none = stopper(['absent'], others);
    expect(await none.result).toBe('absent');
    expect(none.killed).toEqual([]);
  });

  it('refuses a foreign pipe and a silent holder it cannot name, ending nothing', async () => {
    const foreign = stopper(['foreign'], [mine]);
    await expect(foreign.result).rejects.toThrow('held by another programme');
    expect(foreign.killed).toEqual([]);
    const silent = stopper(['unavailable'], others);
    await expect(silent.result).rejects.toThrow('does not answer');
    expect(silent.killed).toEqual([]);
  });
});

/** Parsed by real Windows PowerShell, never run against Task Scheduler. */
describe.runIf(process.platform === 'win32')('on this Windows machine', () => {
  it('ships an inspection script PowerShell parses', async () => {
    const parse = await runWindowsPowerShell(
      [
        '$errors = $null',
        '$null = [Management.Automation.Language.Parser]::ParseInput($env:PUDDLE_SCRIPT, [ref]$null, [ref]$errors)',
        "[Console]::Out.Write('parsed:' + (($errors | ForEach-Object { $_.Message }) -join ';'))",
      ].join('\n'),
      { PUDDLE_SCRIPT: SUPERVISOR_TASK_SCRIPTS.inspect },
      60_000,
    );
    expect(parse.stdout).toBe('parsed:');
  }, 70_000);
});
