import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  hostRemovalServicesSchema,
  hostRemovalUnregisterPlan,
  type SupervisorResponseV2,
  type SupervisorV2Verb,
} from '@puddle/shared';
import {
  supervisorTaskAction,
  supervisorTaskName,
  type PowerShellRunner,
} from '@puddle/shared/node/platform';
import type { HostRemovalGuard } from '../../../../src/host/removal/guard.js';
import { HostRemovalServiceOperation } from '../../../../src/host/removal/operations/services.js';
import { HostRemovalServiceRestore } from '../../../../src/host/removal/restoration/services.js';
import { resolveWindowsRemovalSeams } from '../../../../src/host/removal/windows/seams.js';
import {
  reviewWindowsRemoval,
  verifyWindowsRemovalUnregistered,
} from '../../../../src/host/removal/windows/service.js';
import {
  REMOVAL_TASK_SCRIPTS,
  REMOVAL_TASK_XML_BYTES,
  WINDOWS_ENVIRONMENT_VALUE_CHARS,
} from '../../../../src/host/removal/windows/task.js';
import { logHeldReleaseCollection } from '../../../../src/host/installation/collection/held.js';

/**
 * Host removal of a Windows home (stage 4 plan, S4-11), on every OS: Task
 * Scheduler is a fake PowerShell runner holding tasks in memory, the
 * supervisor a fake answering version 2 verbs, and the guard a stand-in that
 * holds no lock. Nothing here reaches Task Scheduler, a pipe or a process.
 */

const SID = 'S-1-5-21-1000-2000-3000-1001';
const OTHER_SID = 'S-1-5-21-1000-2000-3000-1002';
const PID = 4242;
const CREATED = 1_700_000_000_000;
const XML = '<?xml version="1.0" encoding="UTF-16"?>\n<Task>the reviewed definition</Task>';

interface Task {
  owner: string;
  execute: string;
  arguments: string;
  xml: string;
}

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function fixture(supervision: 'task' | 'detached' = 'task') {
  const home = mkdtempSync(join(tmpdir(), 'puddle-remove-windows-'));
  homes.push(home);
  mkdirSync(join(home, 'bin', 'versions', 'r1'), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, 'supervisor'), supervision, { mode: 0o600 });
  const name = supervisorTaskName(home);
  const action = supervisorTaskAction(home);
  const tasks = new Map<string, Task>();
  if (supervision === 'task')
    tasks.set(name, { owner: SID, execute: action.command, arguments: action.arguments, xml: XML });
  const scripts: string[] = [];
  const registered: string[] = [];
  const behaviour = { unregisterDeletes: true, exportError: '' };

  const powershell: PowerShellRunner = async (script, env) => {
    const kind = (
      Object.keys(REMOVAL_TASK_SCRIPTS) as Array<keyof typeof REMOVAL_TASK_SCRIPTS>
    ).find((each) => REMOVAL_TASK_SCRIPTS[each] === script);
    if (!kind) throw new Error('an unexpected script');
    scripts.push(kind);
    const task = tasks.get(env.PUDDLE_TASK_NAME!);
    const encode = (xml: string) => Buffer.from(xml, 'utf8').toString('base64');
    let out: Record<string, unknown>;
    if (kind === 'export') {
      out = task
        ? {
            state: 'present',
            owner: task.owner,
            me: SID,
            actions: 1,
            execute: task.execute,
            arguments: task.arguments,
            xml: encode(task.xml),
            error: behaviour.exportError,
          }
        : { state: 'absent', me: SID, error: behaviour.exportError };
    } else if (kind === 'unregister') {
      out = { state: task ? 'present' : 'absent', removed: false, error: '' };
      if (task) {
        if (task.owner !== env.PUDDLE_TASK_OWNER)
          out.error = 'the scheduled task of this name belongs to another account';
        else if (
          task.execute !== env.PUDDLE_TASK_COMMAND ||
          task.arguments !== env.PUDDLE_TASK_ARGUMENTS
        )
          out.error = 'the scheduled task of this name runs another programme';
        else if (encode(task.xml) !== env.PUDDLE_TASK_SOURCE)
          out.error = 'the scheduled task of this name changed since the removal review';
        else {
          if (behaviour.unregisterDeletes) tasks.delete(env.PUDDLE_TASK_NAME!);
          out.removed = true;
        }
      }
    } else {
      out = { registered: false, error: '' };
      if (task) out.error = 'a scheduled task of this name already exists';
      else {
        const xml = Buffer.from(env.PUDDLE_TASK_SOURCE!, 'base64').toString('utf8');
        registered.push(xml);
        // Task Scheduler registers the definition as this user's.
        tasks.set(env.PUDDLE_TASK_NAME!, {
          owner: SID,
          execute: action.command,
          arguments: action.arguments,
          xml,
        });
        out.registered = true;
      }
    }
    return { code: 0, stdout: `${JSON.stringify(out)}\n`, stderr: '' };
  };

  const state = {
    alive: true,
    daemon: 'running' as 'running' | 'stopped',
    connector: 'running' as 'running' | 'stopped',
  };
  const verbs: SupervisorV2Verb[] = [];
  const service = (running: 'running' | 'stopped') => ({
    state: running,
    pid: running === 'running' ? PID + 1 : null,
    created_at_ms: running === 'running' ? CREATED + 1 : null,
    restarts: 0,
    given_up: false,
  });
  const reply = (): SupervisorResponseV2 => ({
    t: 'supervisor',
    v: 2,
    proof: 'a'.repeat(64),
    pid: PID,
    created_at_ms: CREATED,
    stopping: false,
    contained: false,
    daemon: service(state.daemon),
    connector: service(state.connector),
  });
  let clock = 0;
  const seams = resolveWindowsRemovalSeams(home, {
    powershell,
    supervisor: async (_home, t) => {
      if (!state.alive) return { kind: 'absent' };
      verbs.push(t);
      if (t === 'stop-connector') state.connector = 'stopped';
      if (t === 'stop-daemon') state.daemon = 'stopped';
      if (t === 'shutdown') {
        state.alive = false;
        return { kind: 'proven', reply: { ...reply(), stopping: true } };
      }
      return { kind: 'proven', reply: { ...reply(), outcome: 'accepted' } };
    },
    hostPipeServed: async () => state.alive && state.daemon === 'running',
    processes: async () =>
      state.alive
        ? [
            {
              pid: PID,
              ppid: 1,
              name: 'node.exe',
              command: 'node',
              commandLine: null,
              createdAtMs: CREATED,
            } as never,
          ]
        : [],
    alive: (pid) => state.alive && pid === PID,
    userSid: () => SID,
    acl: () => {
      throw new Error('the stand-in guard checks no ACL');
    },
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  });
  let controlling = false;
  const guard = {
    home,
    platform: 'win32',
    windows: seams,
    requireHeld() {},
    requireController() {
      if (!controlling) throw new Error('Host removal does not own the runtime controller');
    },
    selectedRelease: () => join(home, 'bin', 'versions', 'r1'),
    versions: () => join(home, 'bin', 'versions'),
    commands: (run: unknown) => run,
  } as unknown as HostRemovalGuard;
  return {
    home,
    name,
    action,
    tasks,
    scripts,
    registered,
    behaviour,
    state,
    verbs,
    guard,
    options: { authorised: () => true },
    control(on: boolean) {
      controlling = on;
    },
    record: join(home, 'installation', 'removal', 'services.json'),
  };
}

describe('Windows host removal review', () => {
  it('records the exported task definition and the supervisor identity', async () => {
    const f = fixture();
    const review = await reviewWindowsRemoval(f.guard);
    expect(review).toMatchObject({
      target: { kind: 'windows', name: f.name, domain: SID },
      component: 'daemon',
      supervision: 'task',
      definition: `\\${f.name}`,
      process: { kind: 'windows', pid: PID, created_at_ms: CREATED },
    });
    const operation = await HostRemovalServiceOperation.prepare(f.guard, [review], f.options);
    const journal = operation.read();
    // The recorded source is Export-ScheduledTask's exact text, UTF-8 in base64.
    expect(Buffer.from(journal.services[0]!.source, 'base64').toString('utf8')).toBe(XML);
    expect(journal.actions.map(({ action }) => action)).toEqual([
      'stop-daemon',
      'unregister-shutdown-daemon',
      'unregister-delete-daemon',
    ]);
    expect(JSON.parse(readFileSync(f.record, 'utf8'))).toEqual(journal);
    // A review asks nothing of the supervisor beyond its report.
    expect(f.verbs.every((verb) => verb === 'daemon')).toBe(true);
  });

  it('refuses a task of another principal or another action before anything is recorded', async () => {
    const owner = fixture();
    owner.tasks.get(owner.name)!.owner = OTHER_SID;
    await expect(reviewWindowsRemoval(owner.guard)).rejects.toThrow(/another user/);

    const programme = fixture();
    programme.tasks.get(programme.name)!.execute = 'C:\\Windows\\System32\\cmd.exe';
    await expect(reviewWindowsRemoval(programme.guard)).rejects.toThrow(/another definition/);

    const missing = fixture();
    missing.tasks.clear();
    await expect(reviewWindowsRemoval(missing.guard)).rejects.toThrow(/no scheduled task/);
    for (const f of [owner, programme, missing]) expect(existsSync(f.record)).toBe(false);
  });

  it('refuses a definition too large for the environment variable that carries it', async () => {
    // At the bound, the base64 the later steps receive fits one variable.
    const largest = '<Task>'.padEnd(REMOVAL_TASK_XML_BYTES - '</Task>'.length, 'x') + '</Task>';
    expect(Buffer.byteLength(largest)).toBe(REMOVAL_TASK_XML_BYTES);
    expect(Buffer.from(largest).toString('base64').length).toBeLessThanOrEqual(
      WINDOWS_ENVIRONMENT_VALUE_CHARS,
    );
    const fits = fixture();
    fits.tasks.get(fits.name)!.xml = largest;
    await expect(reviewWindowsRemoval(fits.guard)).resolves.toMatchObject({ component: 'daemon' });

    // One byte more is refused at review, before any record is written. A
    // 24 KiB task (whose base64 would no longer fit) is refused the same way.
    for (const size of [REMOVAL_TASK_XML_BYTES + 1, 24 * 1024 + 1]) {
      const large = fixture();
      large.tasks.get(large.name)!.xml = '<Task>'.padEnd(size - '</Task>'.length, 'x') + '</Task>';
      await expect(reviewWindowsRemoval(large.guard)).rejects.toThrow(/could not be read/);
      expect(existsSync(large.record)).toBe(false);
    }
  });

  it('reads a detached home from its marker without asking Task Scheduler', async () => {
    const f = fixture('detached');
    const review = await reviewWindowsRemoval(f.guard);
    expect(review.supervision).toBe('detached');
    const operation = await HostRemovalServiceOperation.prepare(f.guard, [review], f.options);
    expect(Buffer.from(operation.read().services[0]!.source, 'base64').toString()).toBe('detached');
    await operation.stop('daemon');
    f.control(true);
    await operation.unregister('daemon');
    expect(f.verbs.filter((verb) => verb !== 'daemon')).toEqual([
      'stop-connector',
      'stop-daemon',
      'shutdown',
    ]);
    expect(f.scripts).toEqual([]);
    // The marker stays: a detached home keeps its supervision for a reinstall.
    expect(readFileSync(join(f.home, 'supervisor'), 'utf8')).toBe('detached');
  });
});

describe('Windows host removal steps', () => {
  it('stops, shuts down, deletes the exact task and restores the recorded definition', async () => {
    const f = fixture();
    const operation = await HostRemovalServiceOperation.prepare(
      f.guard,
      [await reviewWindowsRemoval(f.guard)],
      f.options,
    );
    await operation.stop('daemon');
    // The supervisor stays resident through runtime disposition.
    expect(f.state).toEqual({ alive: true, daemon: 'stopped', connector: 'stopped' });
    expect(f.verbs.filter((verb) => verb !== 'daemon')).toEqual(['stop-connector', 'stop-daemon']);

    await expect(operation.unregister('daemon')).rejects.toThrow(/controller/);
    f.control(true);
    await operation.unregister('daemon');
    expect(f.state.alive).toBe(false);
    expect(f.tasks.has(f.name)).toBe(false);
    expect(f.scripts.filter((each) => each === 'unregister')).toHaveLength(1);
    expect(operation.read().actions.every(({ state }) => state === 'finished')).toBe(true);

    const restore = new HostRemovalServiceRestore(
      f.guard,
      HostRemovalServiceOperation.open(f.guard, f.options),
      f.options,
    );
    await restore.restore();
    // Exactly the recorded bytes, registered once and never over another task.
    expect(f.registered).toEqual([XML]);
    expect(f.tasks.get(f.name)?.xml).toBe(XML);
    await restore.handoff();
    expect(existsSync(f.record)).toBe(false);
    expect(existsSync(join(f.home, 'installation', 'removal', 'restored-services.json'))).toBe(
      true,
    );
    // Restoration starts nothing: the ordinary selected-daemon start does that.
    expect(f.state.alive).toBe(false);
  });

  it('requires positive absence and never deletes again after a consumed attempt', async () => {
    const f = fixture();
    const operation = await HostRemovalServiceOperation.prepare(
      f.guard,
      [await reviewWindowsRemoval(f.guard)],
      f.options,
    );
    await operation.stop('daemon');
    f.control(true);
    f.behaviour.unregisterDeletes = false;
    await expect(operation.unregister('daemon')).rejects.toThrow(/unregistration is unconfirmed/);
    expect(operation.read().actions.map(({ state }) => state)).toEqual([
      'finished',
      'finished',
      'started',
    ]);
    await expect(operation.unregister('daemon')).rejects.toThrow(/already attempted/);
    await expect(operation.continueUnregistration('daemon')).rejects.toThrow(/unconfirmed/);
    expect(f.scripts.filter((each) => each === 'unregister')).toHaveLength(1);

    // Once Task Scheduler reports the task absent, observation completes it.
    f.tasks.delete(f.name);
    await operation.continueUnregistration('daemon');
    expect(operation.read().actions.every(({ state }) => state === 'finished')).toBe(true);
    expect(f.scripts.filter((each) => each === 'unregister')).toHaveLength(1);
  });

  it('never takes an unreadable Task Scheduler for absence', async () => {
    const f = fixture();
    const review = await reviewWindowsRemoval(f.guard);
    f.state.alive = false;
    f.tasks.delete(f.name);
    f.control(true);
    f.behaviour.exportError = 'Access is denied.';
    await expect(verifyWindowsRemovalUnregistered(f.guard, review, () => true)).rejects.toThrow(
      /Task Scheduler refused the request/,
    );
  });

  it('refuses a task changed since the review instead of deleting it', async () => {
    const f = fixture();
    const operation = await HostRemovalServiceOperation.prepare(
      f.guard,
      [await reviewWindowsRemoval(f.guard)],
      f.options,
    );
    await operation.stop('daemon');
    f.control(true);
    f.tasks.get(f.name)!.xml = '<Task>replaced</Task>';
    await expect(operation.unregister('daemon')).rejects.toThrow(/source changed/);
    expect(f.tasks.has(f.name)).toBe(true);
    expect(f.scripts).not.toContain('unregister');
  });

  it('refuses to restore over an existing task of the name', async () => {
    const f = fixture();
    const operation = await HostRemovalServiceOperation.prepare(
      f.guard,
      [await reviewWindowsRemoval(f.guard)],
      f.options,
    );
    await operation.stop('daemon');
    f.control(true);
    await operation.unregister('daemon');
    const restore = new HostRemovalServiceRestore(
      f.guard,
      HostRemovalServiceOperation.open(f.guard, f.options),
      f.options,
    );
    f.tasks.set(f.name, {
      owner: SID,
      execute: f.action.command,
      arguments: f.action.arguments,
      xml: '<Task>someone else</Task>',
    });
    await expect(restore.restore()).rejects.toThrow(/unregistration is unconfirmed/);
    expect(f.registered).toEqual([]);
    expect(f.tasks.get(f.name)?.xml).toBe('<Task>someone else</Task>');
  });

  it('cancels only an unattempted plan; an attempted one requires recovery', async () => {
    const f = fixture();
    const review = await reviewWindowsRemoval(f.guard);
    const first = await HostRemovalServiceOperation.prepare(f.guard, [review], f.options);
    first.cancel();
    expect(existsSync(f.record)).toBe(false);
    expect(f.state).toEqual({ alive: true, daemon: 'running', connector: 'running' });
    expect(f.tasks.has(f.name)).toBe(true);

    const second = await HostRemovalServiceOperation.prepare(f.guard, [review], f.options);
    await second.stop('daemon');
    expect(() => second.cancel()).toThrow(/requires recovery/);
    expect(existsSync(f.record)).toBe(true);
  });
});

describe('Windows host removal records', () => {
  it('accept one daemon supervisor with the stepwise plan only', async () => {
    const f = fixture();
    const operation = await HostRemovalServiceOperation.prepare(
      f.guard,
      [await reviewWindowsRemoval(f.guard)],
      f.options,
    );
    const journal = operation.read();
    expect(hostRemovalServicesSchema.parse(journal)).toEqual(journal);
    const review = journal.services[0]!.review;
    expect(hostRemovalUnregisterPlan(review)).toEqual([
      'unregister-shutdown-daemon',
      'unregister-delete-daemon',
    ]);
    const refused = (change: (copy: typeof journal) => void) => {
      const copy = structuredClone(journal);
      change(copy);
      return hostRemovalServicesSchema.safeParse(copy).success;
    };
    expect(
      refused((copy) => {
        copy.actions = [{ action: 'unregister-daemon', state: 'planned' }];
      }),
    ).toBe(false);
    expect(
      refused((copy) => {
        copy.services[0]!.review.definition = '\\Puddle elsewhere';
      }),
    ).toBe(false);
    expect(
      refused((copy) => {
        copy.services[0]!.review.component = 'connector';
      }),
    ).toBe(false);
    expect(
      refused((copy) => {
        delete (copy.services[0]!.review as { supervision?: string }).supervision;
      }),
    ).toBe(false);
    expect(
      refused((copy) => {
        copy.services.push(structuredClone(copy.services[0]!));
      }),
    ).toBe(false);
  });
});

describe('held release collection', () => {
  it('logs how many release trees a Windows home keeps', () => {
    const home = mkdtempSync(join(tmpdir(), 'puddle-held-collection-'));
    homes.push(home);
    const lines: string[] = [];
    logHeldReleaseCollection(home, (line) => lines.push(line));
    mkdirSync(join(home, 'bin', 'versions', '0.5.0~a'), { recursive: true });
    mkdirSync(join(home, 'bin', 'versions', '0.5.1~b'), { recursive: true });
    writeFileSync(join(home, 'bin', 'versions', 'stray'), '');
    logHeldReleaseCollection(home, (line) => lines.push(line));
    expect(lines).toEqual([
      'release collection is held on Windows hosts: 0 release tree(s) under bin\\versions are kept',
      'release collection is held on Windows hosts: 2 release tree(s) under bin\\versions are kept',
    ]);
  });
});
