import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { connect } from 'node:net';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { listWindowsProcesses } from '@puddle/shared/node/platform';
import type { LifecycleLaunchResource } from '../../../src/agents/adapter.js';
import { codexDriver } from '../../../src/agents/codex/headless.js';
import { prepareHeadless } from '../../../src/agents/headless/control.js';
import { WINDOWS_HEADLESS_TOKEN } from '../../../src/agents/headless/terminal-source.js';
import { context } from '../../helpers/agents/headless.js';
import {
  role,
  stillRunning,
  stopMarked,
  survivors,
  waitUntil,
} from '../../helpers/process-trees.js';
import { sparedTreeMembers, writeSparedTree } from '../../helpers/spared-trees.js';

/**
 * Headless turns on Windows, for real: the token-gated pipe, the driver
 * (agents/headless/terminal-source.ts) and the owner's console stop through
 * this process's ConPTY helper (pty/own-console.ts). The CLI is the spared
 * tree of the compile and notebook stops (helpers/spared-trees.ts): a
 * console programme that leaves processes on its console (`attached`, and
 * `orphan-attached` through `cmd /c start /b`), one detached, GUI programmes
 * and one in a console of its own (Start-Process -WindowStyle Hidden).
 */
describe.runIf(process.platform === 'win32')('headless turns on Windows', () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  /** A headless resource whose CLI is `args` under node, and its driver, started hidden. */
  async function headless(args: string[], cwd: string) {
    const resource: LifecycleLaunchResource = await prepareHeadless(context, {
      ...codexDriver(context),
      binary: process.execPath,
      env: {},
      command: () => ({ args, stdin: '' }),
    });
    const terminal = spawn(resource.binary!, resource.args, {
      cwd,
      env: { ...process.env, ...resource.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    terminal.stdout.resume();
    terminal.stderr.resume();
    const closed = once(terminal, 'close');
    cleanups.push(async () => {
      await resource.dispose();
      if (terminal.exitCode === null && terminal.signalCode === null) terminal.kill();
      await closed;
    });
    await waitUntil(() => resource.control!.ready, 20_000, 'the driver');
    return { resource, control: resource.control!, terminal, closed };
  }

  async function tree() {
    const spared = await writeSparedTree();
    cleanups.push(() => stopMarked(spared.marker));
    return spared;
  }

  const ENDING = ['agent', 'attached', 'orphan-attached'];
  const SPARED = ['detached', 'gui', 'gui-child', 'gui-child', 'start-process'];

  it('lets only its owner, SYSTEM and Administrators write to the pipe, and admits only the token', async () => {
    const spared = await tree();
    const resource = await prepareHeadless(context, codexDriver(context));
    cleanups.push(async () => {
      await resource.dispose();
    });
    const pipe = resource.args[2]!;
    expect(pipe).toMatch(/^\\\\\.\\pipe\\puddle-headless-[0-9a-f-]{36}$/);
    const token = resource.env![WINDOWS_HEADLESS_TOKEN]!;
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(resource.args.join(' ')).not.toContain(token);

    // Everyone may open it for reading, as Node creates every pipe; nobody else may write.
    const name = pipe.slice('\\\\.\\pipe\\'.length);
    const script =
      `$p = New-Object System.IO.Pipes.NamedPipeClientStream('.', '${name}', ` +
      `[System.IO.Pipes.PipeDirection]::In); $p.Connect(5000); ` +
      `$p.GetAccessControl().GetSecurityDescriptorSddlForm('Access'); $p.Dispose()`;
    const ps = `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
    const [{ stdout: sddl }, { stdout: sid }] = await Promise.all([
      promisify(execFile)(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true,
      }),
      promisify(execFile)(
        ps,
        [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
        ],
        { windowsHide: true },
      ),
    ]);
    const aces = [...sddl.trim().matchAll(/\(A;[^;]*;([^;]*);[^;]*;[^;]*;([^)]*)\)/g)].map(
      (match) => ({ rights: match[1]!, trustee: match[2]! }),
    );
    expect(aces.length).toBeGreaterThan(0);
    const writers = new Set(['SY', 'BA', 'OW', sid.trim()]);
    for (const ace of aces)
      if (!writers.has(ace.trustee)) expect(ace).toEqual({ trustee: ace.trustee, rights: 'FR' });

    // A client without the token never receives anything, and is closed.
    const intruder = connect(pipe);
    let received = '';
    intruder.on('data', (data) => (received += String(data)));
    intruder.on('error', () => {});
    const intruderClosed = once(intruder, 'close');
    await once(intruder, 'connect');
    intruder.write(`${JSON.stringify({ type: 'ready', token: 'f'.repeat(64) })}\n`);
    await intruderClosed;
    expect(received).toBe('');

    // The driver with the token is admitted, and its command line never names it.
    const terminal = spawn(resource.binary!, resource.args, {
      cwd: spared.marker,
      env: { ...process.env, ...resource.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    terminal.stdout.resume();
    terminal.stderr.resume();
    const closed = once(terminal, 'close');
    cleanups.push(async () => {
      if (terminal.exitCode === null && terminal.signalCode === null) terminal.kill();
      await closed;
    });
    await waitUntil(() => resource.control!.ready, 20_000, 'the driver');
    const row = (await listWindowsProcesses({ fresh: true })).find((e) => e.pid === terminal.pid);
    expect(row?.commandLine ?? '').not.toContain(token);
    // A second holder of the token is refused once the driver holds the channel.
    const late = connect(pipe);
    let lateReceived = '';
    late.on('data', (data) => (lateReceived += String(data)));
    late.on('error', () => {});
    const lateClosed = once(late, 'close');
    await once(late, 'connect');
    late.write(`${JSON.stringify({ type: 'ready', token })}\n`);
    await lateClosed;
    expect(lateReceived).toBe('');
    expect(resource.control!.ready).toBe(true);
  });

  it('cancelling ends the CLI and what it left on its console, spares what left it, and admits no turn before', async () => {
    const spared = await tree();
    const { control } = await headless(spared.args, spared.marker);
    const abort = new AbortController();
    const reply = control.ask('question', abort.signal).catch((error: unknown) => error);
    const members = await sparedTreeMembers(spared.marker);
    const ending = members.filter((entry) => ENDING.includes(role(entry)));
    const left = members.filter((entry) => !ENDING.includes(role(entry)));
    expect(left.map(role).sort()).toEqual([...SPARED].sort());
    expect(control.ready).toBe(false);
    abort.abort();
    expect(String(await reply)).toMatch(/cancelled/);
    // Admitted again only now, with everything that was on the CLI's console gone.
    expect(await survivors(ending, 0)).toEqual([]);
    expect(control.ready).toBe(true);
    expect((await stillRunning(left)).map(role).sort()).toEqual([...SPARED].sort());
  });

  it('an owner stop ends a running turn as a cancel does', async () => {
    const spared = await tree();
    const { resource, control, closed } = await headless(spared.args, spared.marker);
    const reply = control.ask('question', new AbortController().signal).catch((e: unknown) => e);
    const members = await sparedTreeMembers(spared.marker);
    const ending = members.filter((entry) => ENDING.includes(role(entry)));
    const left = members.filter((entry) => !ENDING.includes(role(entry)));
    await resource.dispose();
    expect(await survivors(ending, 0)).toEqual([]);
    expect((await stillRunning(left)).map(role).sort()).toEqual([...SPARED].sort());
    expect(String(await reply)).toMatch(/Agent terminal closed/);
    // The driver goes once its connection does.
    await closed;
  });

  it('a driver that ends takes its CLI, and the owner ends what was on its console', async () => {
    const spared = await tree();
    const { resource, control, terminal, closed } = await headless(spared.args, spared.marker);
    const reply = control.ask('question', new AbortController().signal).catch((e: unknown) => e);
    const members = await sparedTreeMembers(spared.marker);
    const ending = members.filter((entry) => ENDING.includes(role(entry)));
    const left = members.filter((entry) => !ENDING.includes(role(entry)));
    terminal.kill();
    await closed;
    expect(String(await reply)).toMatch(/Agent terminal closed/);
    await resource.dispose();
    expect(await survivors(ending, 0)).toEqual([]);
    expect((await stillRunning(left)).map(role).sort()).toEqual([...SPARED].sort());
  });
});
