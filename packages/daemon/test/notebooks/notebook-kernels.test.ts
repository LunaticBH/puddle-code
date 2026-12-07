import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { NOTEBOOK_BRIDGE, NOTEBOOK_RUNTIME_CLEANUP } from '../../src/notebooks/bridge.js';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { killProcessTree } from '@puddle/shared/node/platform';
import type { RepoStore } from '../../src/db/stores/repos.js';
import type { SessionStore } from '../../src/db/stores/sessions.js';
import { NO_SESSION } from '../../src/http/routes/worktrees/worktree-shared.js';
import { NotebookKernels, pythonFor } from '../../src/notebooks/kernels.js';
import { pythonEnvironment } from '../../src/notebooks/python-env.js';
import { CodeProvider } from '../../src/code/provider.js';
import { findCodeExecutable } from '../../src/code/discovery.js';
import { CODE_RECIPES } from '../../src/code/recipes.js';
import { notebookPythonEnvironment } from '../helpers/notebooks/python.js';

const windows = process.platform === 'win32';

it('keeps the bridge script within the Windows command-line limit', () => {
  // `python -u -c <bridge>`: CreateProcess accepts at most 32,767 characters.
  expect(NOTEBOOK_BRIDGE.length).toBeLessThan(30_000);
});

// Windows refuses to delete a file another handle holds open; POSIX does not,
// so there is nothing to hold the directory there.
const cleanupPython = windows ? findCodeExecutable(['python', 'py']) : null;
it.skipIf(!cleanupPython)(
  'removes the kernel runtime directory once an exiting kernel lets its connection file go (skipped: not Windows, or no Python on this host)',
  async () => {
    const parent = mkdtempSync(join(tmpdir(), 'puddle-kernel-cleanup-'));
    onTestFinished(() => rmSync(parent, { recursive: true, force: true }));
    const script = [
      'import asyncio, os, sys, tempfile, threading',
      NOTEBOOK_RUNTIME_CLEANUP,
      'def held(seconds):',
      "    runtime = tempfile.TemporaryDirectory(prefix='puddle-kernel-', dir=sys.argv[1])",
      "    connection = open(os.path.join(runtime.name, 'kernel.json'), 'w')",
      '    if seconds is not None:',
      '        threading.Timer(seconds, connection.close).start()',
      '    asyncio.run(remove_runtime(runtime))',
      '    print(os.path.exists(runtime.name))',
      '    connection.close()',
      // Let go a moment after the first attempt: removed.
      'held(0.3)',
      // Never let go: given up within its bound, without an error.
      'held(None)',
    ].join('\n');
    const child = spawn(cleanupPython!, ['-I', '-c', script, parent], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    let errors = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (errors += chunk.toString()));
    const [code] = (await once(child, 'exit')) as [number | null];
    expect(errors).toBe('');
    expect(code).toBe(0);
    expect(output.split(/\r?\n/).filter(Boolean)).toEqual(['False', 'True']);
  },
  30_000,
);

// Integration with installed Jupyter, without starting puddled or a server.
// Minimal CI hosts skip it; the ordinary provider suite uses deterministic runners.
it.skipIf(!findCodeExecutable(['jupyter-nbconvert']))(
  'executes in the selected venv without a global nbconvert executable',
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'puddle-python-kernel-')));
    // A Windows console script is a launcher executable without a shebang line.
    const python = await pythonFor(findCodeExecutable(['jupyter-nbconvert'])!);
    const deps = { sessions: {} as SessionStore, repos: {} as RepoStore };
    const kernels = new NotebookKernels(deps);
    onTestFinished(async () => {
      await kernels.dispose();
      rmSync(root, { recursive: true, force: true });
    });
    await notebookPythonEnvironment(python, join(root, 'custom env'));
    const source = { session: NO_SESSION, root, path: 'environment.ipynb' };
    writeFileSync(
      join(root, source.path),
      JSON.stringify({
        cells: [
          {
            id: 'python',
            cell_type: 'code',
            metadata: {},
            source: 'import sys\nprint(sys.prefix)',
            outputs: [],
            execution_count: null,
          },
        ],
        metadata: {},
        nbformat: 4,
        nbformat_minor: 5,
      }),
    );
    const selected = await kernels.action({
      source,
      action: 'select-python',
      python: 'custom env',
    });
    expect(selected).toMatchObject({
      state: 'idle',
      environment: {
        python: join(root, 'custom env', windows ? 'Scripts/python.exe' : 'bin/python'),
        ipykernel: true,
        nbconvert: true,
      },
    });
    const provider = new CodeProvider(
      CODE_RECIPES.find((recipe) => recipe.id === 'notebook')!,
      { ...deps, notebooks: kernels, discover: () => null },
    );
    const result = await provider.run(source, { mode: 'on_demand', command: null });
    const file = result.artifacts[0]!.file;
    expect(
      JSON.parse(readFileSync(join(file.root!, file.path), 'utf8')).cells[0].outputs[0].text.join(
        '',
      ),
    ).toBe(join(root, 'custom env') + '\n');
    await kernels.action({ source, action: 'shutdown' });
    expect(await kernels.action({ source, action: 'restart' })).toMatchObject({
      state: 'idle',
      environment: { python: selected.environment!.python },
    });
  },
  30_000,
);

it.skipIf(!findCodeExecutable(['jupyter-nbconvert']))(
  'retains kernel state across runs, interrupts, restarts and shuts down cleanly',
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'puddle-notebook-kernel-')));
    const deps = { sessions: {} as SessionStore, repos: {} as RepoStore };
    const kernels = new NotebookKernels(deps);
    onTestFinished(async () => {
      await kernels.dispose();
      rmSync(root, { recursive: true, force: true });
    });
    const provider = new CodeProvider(
      CODE_RECIPES.find((recipe) => recipe.id === 'notebook')!,
      { ...deps, notebooks: kernels },
    );
    const source = { session: NO_SESSION, root, path: 'counter.ipynb' };
    const setCode = (code: string, path = source.path) =>
      writeFileSync(
        join(root, path),
        JSON.stringify({
          nbformat: 4,
          nbformat_minor: 5,
          metadata: {
            kernelspec: { name: 'python3', display_name: 'Python 3', language: 'python' },
          },
          cells: [
            {
              id: 'counter',
              cell_type: 'code',
              metadata: {},
              source: code,
              outputs: [],
              execution_count: null,
            },
          ],
        }),
      );
    const run = async (path = source.path) => {
      const result = await provider.run({ ...source, path }, { mode: 'on_demand', command: null });
      const file = result.artifacts[0]!.file;
      return JSON.parse(readFileSync(join(file.root!, file.path), 'utf8'));
    };
    const waitFor = async (state: string) => {
      for (let attempt = 0; attempt < 200; attempt++) {
        if ((await kernels.status(source)).state === state) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(
        `Kernel did not become ${state}: ${JSON.stringify(await kernels.status(source))}`,
      );
    };
    expect((await kernels.catalogue()).kernels.some((kernel) => kernel.name === 'python3')).toBe(
      true,
    );
    setCode('counter = globals().get("counter", 0) + 1\nprint(counter)');
    expect((await run()).cells[0].outputs[0].text).toEqual(['1\n']);
    expect((await kernels.status(source)).state).toBe('idle');
    const initialInventory = kernels.interruptionInventory();
    expect(initialInventory).toEqual([
      expect.objectContaining({ path: join(root, source.path), state: 'idle', busy: false }),
    ]);
    const second = await run();
    expect(kernels.interruptionInventory()[0]!.instance).toBe(initialInventory[0]!.instance);
    expect(kernels.interruptionInventory()[0]!.revision).toBeGreaterThan(
      initialInventory[0]!.revision,
    );
    expect(second.cells[0].outputs[0].text).toEqual(['2\n']);
    expect(second.cells[0].execution_count).toBe(2);
    setCode('print(globals().get("counter", 0))', 'other.ipynb');
    expect((await run('other.ipynb')).cells[0].outputs[0].text).toEqual(['0\n']);

    const interruptReady = join(root, 'interrupt-ready');
    setCode(
      `from pathlib import Path\nPath(${JSON.stringify(interruptReady)}).touch()\nwhile True:\n    pass`,
    );
    const running = run().catch((error: unknown) => error);
    await waitFor('busy');
    // Busy includes dispatch. Prove the Python cell is executing before testing
    // SIGINT; an idle kernel can consume the signal before its execute request.
    await expect.poll(() => existsSync(interruptReady), { timeout: 10_000 }).toBe(true);
    expect(kernels.interruptionInventory()).toContainEqual(
      expect.objectContaining({ path: join(root, source.path), busy: true }),
    );
    await kernels.action({ source, action: 'interrupt' });
    expect(await running).toBeInstanceOf(Error);
    await waitFor('idle');
    setCode('print(counter)');
    expect((await run()).cells[0].outputs[0].text).toEqual(['2\n']);

    setCode('print("x" * (3 * 1024 * 1024))');
    await expect(run()).rejects.toThrow(/output exceeded/);
    setCode('print(counter)');
    expect((await run()).cells[0].outputs[0].text).toEqual(['2\n']);

    const beforeRestart = kernels
      .interruptionInventory()
      .find((item) => item.path === join(root, source.path))!;
    await kernels.action({ source, action: 'restart' });
    expect(
      kernels.interruptionInventory().find((item) => item.path === beforeRestart.path)!.revision,
    ).toBeGreaterThan(beforeRestart.revision);
    setCode('print(globals().get("counter", 0))');
    expect((await run()).cells[0].outputs[0].text).toEqual(['0\n']);
    await kernels.action({ source, action: 'shutdown' });
    expect((await kernels.status(source)).state).toBe('stopped');
    expect(
      kernels.interruptionInventory().some((item) => item.path === join(root, source.path)),
    ).toBe(false);
    expect((await run()).cells[0].outputs[0].text).toEqual(['0\n']);
    setCode('import os\nos._exit(0)');
    await expect(run()).rejects.toThrow();
    await waitFor('dead');
    await expect(run()).rejects.toThrow(/Restart/);
    await kernels.action({ source, action: 'restart' });
    expect((await kernels.status(source)).state).toBe('idle');
    setCode('while True:\n    pass');
    const stopping = run().catch((error: unknown) => error);
    await waitFor('busy');
    await kernels.action({ source, action: 'shutdown' });
    expect(await stopping).toBeInstanceOf(Error);
    expect((await kernels.status(source)).state).toBe('stopped');
    // Shutdown during discovery must not leave a late-started kernel behind.
    const starting = run().catch((error: unknown) => error);
    await waitFor('starting');
    await kernels.dispose();
    expect(kernels.interruptionInventory()).toEqual([]);
    expect(await starting).toBeInstanceOf(Error);
    expect((await kernels.status(source)).state).toBe('stopped');
  },
  90_000,
);

it.skipIf(!findCodeExecutable(['jupyter-nbconvert'])).each(['ready', 'starting'] as const)(
  'stops a %s kernel when its daemon pipe disappears',
  async (phase) => {
    // A Windows console script is a launcher executable without a shebang line.
    const python = await pythonFor(findCodeExecutable(['jupyter-nbconvert'])!);
    const root = mkdtempSync(join(tmpdir(), 'puddle-kernel-eof-'));
    const kernelDirectory = join(root, 'share', 'kernels', 'slow');
    mkdirSync(kernelDirectory, { recursive: true });
    writeFileSync(
      join(kernelDirectory, 'kernel.json'),
      JSON.stringify({
        argv: [python, '-c', 'import time; time.sleep(120)', '{connection_file}'],
        display_name: 'Slow startup',
        language: 'python',
      }),
    );
    const child = spawn(python, ['-u', '-c', NOTEBOOK_BRIDGE], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...(pythonEnvironment(python) ?? process.env), JUPYTER_PATH: join(root, 'share') },
    });
    const exited = once(child, 'exit');
    let pid: number | null = null;
    let ready = false;
    let catalogue = false;
    let output = '';
    let errors = '';
    child.stderr.on('data', (chunk: Buffer) => {
      errors += chunk.toString();
    });
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      for (;;) {
        const end = output.indexOf('\n');
        if (end < 0) return;
        const message = JSON.parse(output.slice(0, end)) as { event?: string; pid?: number };
        output = output.slice(end + 1);
        if (message.event === 'catalogue') catalogue = true;
        if (message.event === 'spawned') pid = message.pid ?? null;
        if (message.event === 'ready') ready = true;
      }
    });
    onTestFinished(() => {
      child.stdin.end();
      if (child.exitCode === null) {
        child.kill('SIGKILL');
        if (pid && windows) void killProcessTree(pid);
        else if (pid) {
          try {
            process.kill(-pid, 'SIGKILL');
          } catch {
            /* Already stopped. */
          }
        }
      }
      rmSync(root, { recursive: true, force: true });
    });
    const wait = async (predicate: () => boolean) => {
      for (let attempt = 0; attempt < 200; attempt++) {
        if (predicate()) return;
        if (child.exitCode !== null) throw new Error(errors || 'Bridge exited');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(errors || 'Bridge did not respond');
    };
    await wait(() => catalogue);
    child.stdin.write(
      JSON.stringify({
        id: 1,
        op: 'start',
        cwd: root,
        kernel: phase === 'ready' ? 'python3' : 'slow',
      }) + '\n',
    );
    await wait(() => (phase === 'ready' ? ready : pid !== null));
    expect(pid).toBeTypeOf('number');
    // No shutdown message: this is the EOF a dead daemon leaves behind.
    child.stdin.end();
    await exited;
    expect(() => process.kill(pid!, 0)).toThrow();
  },
  20_000,
);
