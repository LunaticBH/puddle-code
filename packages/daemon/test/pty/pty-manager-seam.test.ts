import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ConptyOwner,
  ConptyPtys,
  ConptySpawn,
  ConptyTerminal,
} from '../../src/pty/conpty-lifecycle.js';
import { LogStore } from '../../src/logs/log-store.js';

/**
 * PtyManager's Windows seam (stage 2 plan, S2-4), on every OS: with an
 * injected platform and node-pty replaced, the POSIX path hands node-pty
 * exactly what it always did, and the win32 path hands every start, stop and
 * size to the ConPTY lifecycle, never a signal to node-pty.
 */

interface FakeProc {
  pid: number;
  resize: ReturnType<typeof vi.fn>;
  kill: ReturnType<typeof vi.fn>;
  write: ReturnType<typeof vi.fn>;
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (event: { exitCode: number }) => void): { dispose(): void };
  emitData(data: string): void;
  emitExit(exitCode: number): void;
}

function fakeProc(pid: number): FakeProc {
  const data: ((data: string) => void)[] = [];
  const exits: ((event: { exitCode: number }) => void)[] = [];
  return {
    pid,
    resize: vi.fn(),
    kill: vi.fn(),
    write: vi.fn(),
    onData: (listener) => {
      data.push(listener);
      return { dispose: () => undefined };
    },
    onExit: (listener) => {
      exits.push(listener);
      return { dispose: () => undefined };
    },
    emitData: (chunk) => data.forEach((listener) => listener(chunk)),
    emitExit: (exitCode) => exits.forEach((listener) => listener({ exitCode })),
  };
}

const nodePty = vi.hoisted(() => ({ spawned: [] as unknown[], next: 100 }));

vi.mock('node-pty', () => ({
  default: {
    spawn: vi.fn((file: string, args: unknown, options: unknown) => {
      // Built lazily: the factory runs before this module's helpers exist.
      const proc = fakeProc(nodePty.next++);
      nodePty.spawned.push({ file, args, options, proc });
      return proc;
    }),
  },
}));

const { PtyManager } = await import('../../src/pty/pty-manager.js');
const pty = (await import('node-pty')).default;

interface Spawned {
  file: string;
  args: unknown;
  options: { cwd: string; cols: number; rows: number; env: Record<string, string> };
  proc: FakeProc;
}

/** A ConPTY lifecycle that records what PtyManager asks of it. */
class FakeConpty implements ConptyPtys {
  readonly spawns: { file: string; args: string[]; cwd: string; size: object }[] = [];
  readonly unset: (readonly string[] | undefined)[] = [];
  readonly terminals: FakeTerminal[] = [];
  readonly settled: number[] = [];
  prepared = 0;
  refuse: Error | null = null;
  private next = 500;

  async prepare(): Promise<void> {
    this.prepared++;
    if (this.refuse) throw this.refuse;
  }

  spawn(
    file: string,
    args: string[],
    opts: { cwd: string; env?: Record<string, string>; unsetEnv?: readonly string[] },
    size: { cols: number; rows: number },
  ): ConptySpawn {
    this.spawns.push({ file, args, cwd: opts.cwd, size: { ...size } });
    this.unset.push(opts.unsetEnv);
    // A cast: PtyManager uses only these members of node-pty's IPty.
    const proc = fakeProc(this.next++) as unknown as ConptySpawn['proc'];
    // As planPtySpawn resolves a bare name on the child's Path.
    return { proc, startedAtMs: 1, spawnedAtMs: 2, program: `C:\\tools\\${file}.exe` };
  }

  attach(
    spawned: ConptySpawn,
    size: { cols: number; rows: number },
    owner: ConptyOwner,
  ): ConptyTerminal {
    const terminal = new FakeTerminal(spawned.proc as unknown as FakeProc, size, owner);
    this.terminals.push(terminal);
    return terminal;
  }

  async settle(ms: number): Promise<void> {
    this.settled.push(ms);
  }
}

class FakeTerminal implements ConptyTerminal {
  readonly stops: (string | undefined)[] = [];
  readonly resizes: [number, number][] = [];
  readonly redraws: [number, number][] = [];
  readonly drains: (number | undefined)[] = [];
  reported = false;

  constructor(
    readonly proc: FakeProc,
    readonly size: { cols: number; rows: number },
    readonly owner: ConptyOwner,
  ) {}

  data(): boolean {
    return !this.reported;
  }
  drained(exitCode: number | undefined): void {
    this.drains.push(exitCode);
  }
  stop(signal: string | undefined): void {
    this.stops.push(signal);
  }
  resize(cols: number, rows: number): void {
    this.resizes.push([cols, rows]);
  }
  redraw(cols: number, rows: number): void {
    this.redraws.push([cols, rows]);
  }
  /** The lifecycle's teardown is over. */
  report(exitCode: number): void {
    this.reported = true;
    this.owner.exited(exitCode);
  }
}

function logs(): LogStore {
  return new LogStore(mkdtempSync(join(tmpdir(), 'puddle-seam-logs-')), 64 * 1024);
}

function events(ptys: InstanceType<typeof PtyManager>) {
  const data: { stream: string; term: string; data: string }[] = [];
  const exits: { stream: string; term: string; exitCode: number }[] = [];
  ptys.on('data', (event) => data.push(event));
  ptys.on('exit', (event) => exits.push(event));
  return { data, exits };
}

beforeEach(() => {
  nodePty.spawned.length = 0;
  vi.mocked(pty.spawn).mockClear();
});

describe('PtyManager on POSIX (injected)', () => {
  // A fake lifecycle is passed too: off win32 it must never be used.
  const manager = () => {
    const conpty = new FakeConpty();
    const ptys = new PtyManager(logs(), undefined, undefined, undefined, undefined, {
      platform: 'linux',
      conpty,
      rootsFile: join(tmpdir(), 'never-written.json'),
    });
    return { ptys, conpty };
  };

  it('hands node-pty the file, argv and merged environment it always did', () => {
    const { ptys, conpty } = manager();
    ptys.resize('s', 'agent', 90, 20);
    ptys.spawn('s', 'agent', '/bin/sh', ['-c', 'echo hi'], {
      cwd: '/tmp',
      env: { PUDDLE_SEAM: '1' },
    });
    const [spawned] = nodePty.spawned as Spawned[];
    expect(spawned!.file).toBe('/bin/sh');
    expect(spawned!.args).toEqual(['-c', 'echo hi']);
    expect(spawned!.options).toEqual({
      name: 'xterm-256color',
      cols: 90,
      rows: 20,
      cwd: '/tmp',
      env: { ...process.env, PUDDLE_SEAM: '1' },
    });
    expect(conpty.spawns).toEqual([]);
    expect(conpty.terminals).toEqual([]);
  });

  it('takes the variables an agent must not inherit out of the merged environment (K22)', () => {
    const { ptys } = manager();
    const inherited = process.env['PUDDLE_SEAM_INHERITED'];
    process.env['PUDDLE_SEAM_INHERITED'] = 'daemon';
    try {
      ptys.spawn('s', 'agent', 'gemini', [], {
        cwd: '/tmp',
        env: { PUDDLE_SEAM: '1', PUDDLE_SEAM_OVERRIDE: 'captured' },
        unsetEnv: ['PUDDLE_SEAM_INHERITED', 'PUDDLE_SEAM_OVERRIDE'],
      });
    } finally {
      if (inherited === undefined) delete process.env['PUDDLE_SEAM_INHERITED'];
      else process.env['PUDDLE_SEAM_INHERITED'] = inherited;
    }
    const { env } = (nodePty.spawned as Spawned[])[0]!.options;
    expect(env['PUDDLE_SEAM']).toBe('1');
    expect('PUDDLE_SEAM_INHERITED' in env).toBe(false);
    expect('PUDDLE_SEAM_OVERRIDE' in env).toBe(false);
  });

  it('takes out every variable a trailing * names from the merged environment (K23)', () => {
    const { ptys } = manager();
    const inherited = process.env['PUDDLE_SEAM_PREFIX_INHERITED'];
    process.env['PUDDLE_SEAM_PREFIX_INHERITED'] = 'daemon';
    try {
      ptys.spawn('s', 'agent', 'agy', [], {
        cwd: '/tmp',
        env: { PUDDLE_SEAM: '1', PUDDLE_SEAM_PREFIX_OVERRIDE: 'captured' },
        unsetEnv: ['PUDDLE_SEAM_PREFIX*'],
      });
    } finally {
      if (inherited === undefined) delete process.env['PUDDLE_SEAM_PREFIX_INHERITED'];
      else process.env['PUDDLE_SEAM_PREFIX_INHERITED'] = inherited;
    }
    const { env } = (nodePty.spawned as Spawned[])[0]!.options;
    expect(env['PUDDLE_SEAM']).toBe('1');
    expect('PUDDLE_SEAM_PREFIX_INHERITED' in env).toBe(false);
    expect('PUDDLE_SEAM_PREFIX_OVERRIDE' in env).toBe(false);
  });

  it('passes each signal to node-pty, by PTY and by stream', () => {
    const { ptys, conpty } = manager();
    ptys.spawn('a', 'agent', '/bin/sh', [], { cwd: '/tmp' });
    ptys.spawn('a', 'shell-1', '/bin/sh', [], { cwd: '/tmp' });
    ptys.spawn('b', 'agent', '/bin/sh', [], { cwd: '/tmp' });
    const [a, a1, b] = (nodePty.spawned as Spawned[]).map((spawned) => spawned.proc);
    expect(ptys.kill('a', 'agent')).toBe(true);
    expect(a!.kill).toHaveBeenLastCalledWith(undefined);
    ptys.kill('a', 'agent', 'SIGKILL');
    expect(a!.kill).toHaveBeenLastCalledWith('SIGKILL');
    ptys.killAll('a', 'SIGTERM');
    expect(a!.kill).toHaveBeenLastCalledWith('SIGTERM');
    expect(a1!.kill).toHaveBeenLastCalledWith('SIGTERM');
    expect(b!.kill).not.toHaveBeenCalled();
    ptys.killAll(undefined, 'SIGHUP');
    expect(b!.kill).toHaveBeenLastCalledWith('SIGHUP');
    expect(ptys.kill('none', 'agent')).toBe(false);
    expect(conpty.prepared).toBe(0);
  });

  it('resizes and redraws through node-pty, and settles at once', async () => {
    const { ptys, conpty } = manager();
    ptys.spawn('s', 'agent', '/bin/sh', [], { cwd: '/tmp' });
    const { proc } = (nodePty.spawned as Spawned[])[0]!;
    ptys.resize('s', 'agent', 100, 30);
    // POSIX re-applies even an unchanged size, as it always did.
    ptys.resize('s', 'agent', 100, 30);
    expect(proc.resize.mock.calls).toEqual([
      [100, 30],
      [100, 30],
    ]);
    ptys.redraw('s', 'agent');
    expect(proc.resize.mock.calls.slice(2)).toEqual([
      [101, 30],
      [100, 30],
    ]);
    await ptys.settleTeardowns(5000);
    expect(conpty.settled).toEqual([]);
  });

  it('reports the exit at once, flushing output held by a rebind under its new stream', async () => {
    const { ptys } = manager();
    const seen = events(ptys);
    ptys.spawn('old', 'agent', '/bin/sh', [], { cwd: '/tmp', record: false });
    const { proc } = (nodePty.spawned as Spawned[])[0]!;
    const rebind = ptys.rebindStream('old', 'new');
    proc.emitData('held');
    proc.emitExit(3);
    await rebind;
    expect(seen.data).toEqual([{ stream: 'new', term: 'agent', data: 'held' }]);
    expect(seen.exits).toEqual([{ stream: 'new', term: 'agent', exitCode: 3 }]);
    expect(ptys.has('new', 'agent')).toBe(false);
  });

  it('names the program it launched, the file as given, while the PTY lives (K25)', () => {
    const { ptys } = manager();
    expect(ptys.programFor('s', 'agent')).toBeNull();
    ptys.spawn('s', 'agent', '/usr/bin/codex', [], { cwd: '/tmp', record: false });
    expect(ptys.programFor('s', 'agent')).toBe('/usr/bin/codex');
    (nodePty.spawned as Spawned[])[0]!.proc.emitExit(0);
    expect(ptys.programFor('s', 'agent')).toBeNull();
  });
});

describe('PtyManager on Windows (injected)', () => {
  const manager = () => {
    const conpty = new FakeConpty();
    const ptys = new PtyManager(logs(), undefined, undefined, undefined, undefined, {
      platform: 'win32',
      conpty,
    });
    return { ptys, conpty };
  };

  it('starts every PTY through the lifecycle, at the remembered size, never node-pty', () => {
    const { ptys, conpty } = manager();
    ptys.resize('s', 'agent', 90, 20);
    ptys.spawn('s', 'agent', 'claude', ['--flag'], { cwd: 'C:\\work', env: { A: '1' } });
    expect(pty.spawn).not.toHaveBeenCalled();
    expect(conpty.spawns).toEqual([
      { file: 'claude', args: ['--flag'], cwd: 'C:\\work', size: { cols: 90, rows: 20 } },
    ]);
    expect(conpty.terminals).toHaveLength(1);
    expect(ptys.pidFor('s', 'agent')).toBe(conpty.terminals[0]!.proc.pid);
    expect(() => ptys.spawn('s', 'agent', 'claude', [], { cwd: 'C:\\work' })).toThrow(
      'Terminal already live',
    );
  });

  it('names the program the lifecycle resolved and launched (K25)', () => {
    const { ptys } = manager();
    ptys.spawn('s', 'agent', 'codex', [], { cwd: 'C:\\work' });
    expect(ptys.programFor('s', 'agent')).toBe('C:\\tools\\codex.exe');
    expect(ptys.programFor('s', 'shell')).toBeNull();
  });

  it('hands the lifecycle the variables an agent must not inherit (K22)', () => {
    const { ptys, conpty } = manager();
    ptys.spawn('s', 'agent', 'gemini', [], { cwd: 'C:\\work', unsetEnv: ['GEMINI_API_KEY'] });
    expect(conpty.unset).toEqual([['GEMINI_API_KEY']]);
  });

  it('turns every kill into a lifecycle stop, by PTY and by stream, and no signal reaches node-pty', () => {
    const { ptys, conpty } = manager();
    ptys.spawn('a', 'agent', 'pwsh', [], { cwd: 'C:\\' });
    ptys.spawn('a', 'shell-1', 'pwsh', [], { cwd: 'C:\\' });
    ptys.spawn('b', 'agent', 'pwsh', [], { cwd: 'C:\\' });
    const [a, a1, b] = conpty.terminals;
    ptys.kill('a', 'agent');
    ptys.kill('a', 'agent', 'SIGTERM');
    ptys.kill('a', 'agent', 'SIGHUP');
    ptys.kill('a', 'agent', 'SIGKILL');
    expect(a!.stops).toEqual([undefined, 'SIGTERM', 'SIGHUP', 'SIGKILL']);
    ptys.killAll('a');
    expect(a!.stops.at(-1)).toBeUndefined();
    expect(a1!.stops).toEqual([undefined]);
    expect(b!.stops).toEqual([]);
    ptys.killAll(undefined, 'SIGKILL');
    expect(b!.stops).toEqual(['SIGKILL']);
    for (const terminal of conpty.terminals) expect(terminal.proc.kill).not.toHaveBeenCalled();
  });

  it('sizes and redraws through the lifecycle, with the remembered size', () => {
    const { ptys, conpty } = manager();
    ptys.spawn('s', 'agent', 'pwsh', [], { cwd: 'C:\\' });
    const [terminal] = conpty.terminals;
    ptys.resize('s', 'agent', 100, 30);
    ptys.redraw('s', 'agent');
    expect(terminal!.resizes).toEqual([[100, 30]]);
    expect(terminal!.redraws).toEqual([[100, 30]]);
    expect(terminal!.proc.resize).not.toHaveBeenCalled();
    // The lifecycle reads the newest size, while this is still the live PTY.
    expect(terminal!.owner.size()).toEqual({ cols: 100, rows: 30 });
  });

  it('reports the exit only when the lifecycle does, and drops output after it', () => {
    const { ptys, conpty } = manager();
    const seen = events(ptys);
    ptys.spawn('s', 'agent', 'pwsh', [], { cwd: 'C:\\' });
    const [terminal] = conpty.terminals;
    terminal!.proc.emitData('before');
    // node-pty's exit only tells the lifecycle the output drained.
    terminal!.proc.emitExit(0);
    expect(terminal!.drains).toEqual([0]);
    expect(seen.exits).toEqual([]);
    expect(ptys.has('s', 'agent')).toBe(true);
    terminal!.report(-1);
    expect(seen.exits).toEqual([{ stream: 's', term: 'agent', exitCode: -1 }]);
    expect(ptys.has('s', 'agent')).toBe(false);
    expect(terminal!.owner.size()).toBeUndefined();
    terminal!.proc.emitData('after');
    expect(seen.data.map((event) => event.data)).toEqual(['before']);
  });

  it('flushes output held by a rebind under the new stream when the exit is reported during it', async () => {
    const { ptys, conpty } = manager();
    const seen = events(ptys);
    ptys.spawn('old', 'agent', 'pwsh', [], { cwd: 'C:\\', record: false });
    const [terminal] = conpty.terminals;
    ptys.resize('old', 'agent', 80, 24);
    const rebind = ptys.rebindStream('old', 'new');
    terminal!.proc.emitData('held');
    expect(seen.data).toEqual([]);
    terminal!.report(0);
    await rebind;
    expect(seen.data).toEqual([{ stream: 'new', term: 'agent', data: 'held' }]);
    expect(seen.exits).toEqual([{ stream: 'new', term: 'agent', exitCode: 0 }]);
  });

  it('prepares the lifecycle before a prepared spawn, and refuses the PTY when it cannot', async () => {
    const { ptys, conpty } = manager();
    await ptys.spawnPrepared(
      's',
      'agent',
      'pwsh',
      [],
      { cwd: 'C:\\' },
      { cols: 80, rows: 24 },
      () => true,
    );
    expect(conpty.prepared).toBe(1);
    expect(conpty.spawns.at(-1)!.size).toEqual({ cols: 80, rows: 24 });
    conpty.refuse = new Error('the ConPTY helper could not start');
    await expect(
      ptys.spawnPrepared(
        't',
        'agent',
        'pwsh',
        [],
        { cwd: 'C:\\' },
        { cols: 80, rows: 24 },
        () => true,
      ),
    ).rejects.toThrow('the ConPTY helper could not start');
    expect(ptys.has('t', 'agent')).toBe(false);
    expect(conpty.spawns).toHaveLength(1);
  });

  it('settles the lifecycle’s teardowns within the bound asked', async () => {
    const { ptys, conpty } = manager();
    await ptys.settleTeardowns(5000);
    expect(conpty.settled).toEqual([5000]);
  });
});

// A login's screen can show sign-in addresses (K21 review): memory only.
describe('PtyManager screens kept off the disk', () => {
  it('saves no screen for a PTY spawned without screen persistence, plain or prepared', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'puddle-seam-screens-'));
    const ptys = new PtyManager(logs(), undefined, stateDir, undefined, undefined, {
      platform: 'linux',
      conpty: new FakeConpty(),
    });
    try {
      ptys.spawn('login-3', 'agent', '/bin/sh', [], {
        cwd: '/tmp',
        record: false,
        persistScreen: false,
      });
      await ptys.spawnPrepared(
        'login-4',
        'agent',
        '/bin/sh',
        [],
        { cwd: '/tmp', record: false, persistScreen: false },
        { cols: 80, rows: 24 },
        () => true,
      );
      ptys.spawn('session', 'agent', '/bin/sh', [], { cwd: '/tmp', record: false });
      for (const { proc } of nodePty.spawned as Spawned[])
        proc.emitData('https://sign-in.test\r\n');
      await ptys.closeTerminalStates();
      expect(readdirSync(join(stateDir, 'session'))).toEqual(['agent.terminal.json']);
      for (const login of ['login-3', 'login-4']) {
        const dir = join(stateDir, login);
        expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
      }
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
});
