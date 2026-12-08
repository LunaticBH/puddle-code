import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AgentSignalRequest } from '@puddle/shared';
import {
  encodedCommandRuns,
  windowsShellCommand,
  windowsShellTokens,
} from '../../src/agents/windows-hook-command.js';
import {
  MANAGED_HOOK_HELPERS,
  installHookDispatcher,
  managedHookCommand,
  managedHookEntry,
  runsManagedHelper,
  writeManagedHelper,
} from '../../src/agents/managed-helpers.js';
import {
  claudeHookCommand,
  claudeHookEntry,
  claudeShellCommand,
  installClaudeHookDispatcher,
} from '../../src/agents/claude-code/jobs/hooks.js';
import { refreshClaudeTurnHooks } from '../../src/agents/claude-code/control.js';
import { installStatusHooks } from '../../src/agents/claude-code/hooks.js';
import {
  claudeStatusLineCommand,
  installStatusLine,
  readLiveUsage,
} from '../../src/agents/claude-code/statusline.js';
import { installGeminiLifecycleHooks } from '../../src/agents/gemini-cli/hooks.js';
import { claudeRuntimeAssets } from '../../src/agents/claude-code/runtime-assets.js';
import { geminiRuntimeAssets } from '../../src/agents/gemini-cli/runtime-assets.js';
import { powershellLiteral } from '../../src/agents/shell-quote.js';
import { pinRuntimeAssets } from '../../src/runtime/execution/assets.js';
import { stableNodePath } from '../../src/agents/stable-node.js';
import { RuntimeSignals } from '../../src/runtime/execution/signals.js';
import { gitBashPath, runHook, type HookEntry, type HookShell } from '../helpers/hook-commands.js';

const homes: string[] = [];
const remove = (path: string) =>
  rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
afterEach(() => {
  for (const home of homes.splice(0)) remove(home);
});
function home(prefix = 'puddle-hook-commands-'): string {
  const path = mkdtempSync(join(tmpdir(), prefix));
  homes.push(path);
  return path;
}
const decode = (command: string) =>
  Buffer.from(command.split(' ').at(-1)!, 'base64').toString('utf16le');
const SYSTEM = { SystemRoot: 'C:\\Windows' };
const POWERSHELL = 'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
const FLAGS = '-NoLogo -NoProfile -NonInteractive -EncodedCommand';

describe('windowsShellCommand', () => {
  it('writes plain tokens bare, with / separators, including ~ inside a release segment', () => {
    expect(
      windowsShellCommand(
        [
          'C:\\Users\\a\\node.exe',
          'C:\\Users\\a\\.puddle\\bin\\versions\\v0.5.11~3\\puddle-hooks-v1.mjs',
          'puddle-signal.mjs',
          'session_start',
        ],
        SYSTEM,
      ),
    ).toBe(
      'C:/Users/a/node.exe C:/Users/a/.puddle/bin/versions/v0.5.11~3/puddle-hooks-v1.mjs puddle-signal.mjs session_start',
    );
  });

  it('encodes anything else for System32 Windows PowerShell, keeping the exit status', () => {
    const command = windowsShellCommand(
      ['C:\\Program Files\\nodejs\\node.exe', 'C:\\a\\h.mjs', 'status'],
      SYSTEM,
    );
    expect(command.startsWith(`${POWERSHELL} ${FLAGS} `)).toBe(true);
    expect(decode(command)).toBe(
      "& 'C:\\Program Files\\nodejs\\node.exe' 'C:\\a\\h.mjs' 'status'; exit $LASTEXITCODE",
    );
    // A system root no shell may take bare leaves PowerShell to be found by name.
    expect(
      windowsShellCommand(['C:\\Program Files\\node.exe', 'x'], { SystemRoot: 'D:\\Win Dows' }),
    ).toMatch(/^powershell\.exe -NoLogo /);
  });

  it.each([
    "C:\\Users\\O'Neil $x\\h.mjs",
    'C:\\a\\`whoami`\\h.mjs',
    'C:\\a\\$(Remove-Item x)\\h.mjs',
    'C:\\a\\\u2018quoted\u2019 \u201bthree\u201a\\h.mjs',
    'C:\\a\\é 漢\\h.mjs',
    "it's",
    '',
  ])('round-trips %j through the encoded form as one literal', (token) => {
    const tokens = ['C:\\Program Files\\nodejs\\node.exe', token, 'puddle-turn.mjs'];
    const command = windowsShellCommand(tokens, SYSTEM);
    expect(command).toMatch(new RegExp(`^${POWERSHELL} ${FLAGS} [A-Za-z0-9+/]+={0,2}$`));
    expect(decode(command)).toContain(powershellLiteral(token));
    expect(windowsShellTokens(command)).toEqual(tokens);
    expect(encodedCommandRuns(command, 'puddle-turn.mjs')).toBe(true);
    expect(encodedCommandRuns(command, 'puddle-signal.mjs')).toBe(false);
  });

  it('reads back only commands it could have written', () => {
    expect(windowsShellTokens('C:/a/node.exe C:/a/h.mjs x')).toEqual([
      'C:/a/node.exe',
      'C:/a/h.mjs',
      'x',
    ]);
    for (const foreign of [
      'mine',
      '"C:/a/node.exe" C:/a/h.mjs',
      'node h.mjs | tee log',
      `C:/a/other.exe ${FLAGS} ${Buffer.from("& 'x'", 'utf16le').toString('base64')}`,
      `${POWERSHELL} ${FLAGS} ${Buffer.from('Remove-Item x', 'utf16le').toString('base64')}`,
    ])
      expect(windowsShellTokens(foreign), foreign).toEqual(foreign === 'mine' ? ['mine'] : null);
  });
});

describe('managed hook entries', () => {
  const node = 'C:\\Users\\a\\node.exe';

  it('keeps one allowlist for both dispatchers', () => {
    const dir = home();
    installHookDispatcher(dir, 'win32');
    const sh = readFileSync(join(dir, 'puddle-hooks-v1.sh'), 'utf8');
    const mjs = readFileSync(join(dir, 'puddle-hooks-v1.mjs'), 'utf8');
    expect(sh).toContain(`  ${MANAGED_HOOK_HELPERS.join('|')}) puddle_helper="$1"; shift ;;`);
    expect(mjs).toContain(JSON.stringify(MANAGED_HOOK_HELPERS));
    expect(existsSync(join(home(), 'puddle-hooks-v1.mjs'))).toBe(false);
  });

  it('writes the Node dispatchers only for Windows', () => {
    const posix = home();
    installClaudeHookDispatcher(posix, 'linux');
    expect(existsSync(join(posix, 'puddle-hooks-v1.mjs'))).toBe(false);
    expect(existsSync(join(posix, 'puddle-claude-hooks-v2.mjs'))).toBe(false);
    const windows = home();
    installClaudeHookDispatcher(windows, 'win32');
    expect(readFileSync(join(windows, 'puddle-claude-hooks-v2.mjs'), 'utf8')).toContain(
      'if (process.env.CLAUDE_JOB_DIR) process.exit(0);',
    );
  });

  it('gives Claude the exec form on Windows and the unchanged string elsewhere', () => {
    expect(
      claudeHookEntry('C:\\cfg', 'puddle-signal.mjs', ['status', 'working'], 'win32', node),
    ).toEqual({
      type: 'command',
      command: node,
      args: ['C:\\cfg\\puddle-claude-hooks-v2.mjs', 'puddle-signal.mjs', 'status', 'working'],
    });
    if (process.platform !== 'win32')
      expect(claudeHookEntry('/cfg', 'puddle-signal.mjs', ['status', 'working'])).toEqual({
        type: 'command',
        command: claudeHookCommand('/cfg', 'puddle-signal.mjs', 'status', 'working'),
      });
  });

  it('gives Gemini one shell string on Windows and the unchanged string elsewhere', () => {
    expect(
      managedHookEntry('C:\\cfg\\.gemini', 'puddle-signal.mjs', ['session_start'], 'win32', node),
    ).toEqual({
      type: 'command',
      command:
        'C:/Users/a/node.exe C:/cfg/.gemini/puddle-hooks-v1.mjs puddle-signal.mjs session_start',
    });
    if (process.platform !== 'win32')
      expect(managedHookEntry('/cfg', 'puddle-signal.mjs', ['session_start'])).toEqual({
        type: 'command',
        command: managedHookCommand('/cfg', 'puddle-signal.mjs', 'session_start'),
      });
  });

  it('recognises its entries in shell, encoded and exec forms only', () => {
    const encoded = windowsShellCommand(
      ['C:\\Program Files\\node.exe', 'C:\\cfg\\puddle-hooks-v1.mjs', 'puddle-signal.mjs'],
      SYSTEM,
    );
    for (const entry of [
      { command: "'/bin/sh' '/cfg/puddle-hooks-v1.sh' 'puddle-signal.mjs'" },
      { command: encoded },
      { command: node, args: ['C:\\cfg\\puddle-signal.mjs', 'status', 'working'] },
    ])
      expect(runsManagedHelper(entry, 'puddle-signal.mjs')).toBe(true);
    for (const entry of [
      { command: 'mine' },
      { command: 'mine', args: ['other.mjs'] },
      null,
      'puddle-signal.mjs',
    ])
      expect(runsManagedHelper(entry, 'puddle-signal.mjs')).toBe(false);
    expect(runsManagedHelper({ command: encoded }, 'puddle-turn.mjs')).toBe(false);
  });

  it('migrates the earlier Windows port status line and a previous writer, never a custom one', () => {
    const dir = home();
    const script = win32.join(dir, 'puddle-statusline.mjs');
    const fork = `${POWERSHELL} ${FLAGS} ${Buffer.from(`& ${powershellLiteral('C:\\Program Files\\nodejs\\node.exe')} ${powershellLiteral(script)}`, 'utf16le').toString('base64')}`;
    const previous = claudeStatusLineCommand(dir, 'win32', 'C:\\Old Node\\node.exe');
    const current = claudeStatusLineCommand(dir, 'win32');
    // What earlier builds of this port wrote on Windows: the POSIX line, which no Windows shell runs.
    const posix = claudeShellCommand(dir, 'puddle-statusline.mjs', [], 'linux');
    expect(previous).not.toBe(current);
    for (const command of [fork, previous, posix]) {
      writeFileSync(
        join(dir, 'settings.json'),
        JSON.stringify({ statusLine: { type: 'command', command, padding: 1 } }),
      );
      installStatusLine(dir, 'win32');
      expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).statusLine).toEqual({
        type: 'command',
        command: current,
        padding: 1,
      });
    }
    const custom = windowsShellCommand(
      [
        'C:\\Program Files\\node.exe',
        win32.join(dir, 'puddle-claude-hooks-v2.mjs'),
        'puddle-statusline.mjs',
        '--mine',
      ],
      SYSTEM,
    );
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ statusLine: { type: 'command', command: custom } }),
    );
    installStatusLine(dir, 'win32');
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).statusLine.command).toBe(
      custom,
    );
  });

  it('refreshes the Node of existing Claude turn hooks on Windows, adding none and keeping foreign hooks', () => {
    const dir = home();
    const settingsFile = join(dir, 'settings.json');
    const old = 'C:\\Old Release\\bin\\node.exe';
    const fresh = 'C:\\New Release\\bin\\node.exe';
    const turn = (mode: string, writer: string) =>
      claudeHookEntry(dir, 'puddle-turn.mjs', [mode], 'win32', writer);
    const foreign = { type: 'command', command: 'mine' };
    const written = {
      model: 'x',
      hooks: {
        UserPromptSubmit: [{ hooks: [turn('start', old)] }],
        Stop: [{ hooks: [foreign] }, { matcher: 'm', hooks: [foreign, turn('complete', old)] }],
        StopFailure: [{ hooks: [turn('failed', old)] }],
        SessionStart: [{ hooks: [foreign] }],
      },
    };
    writeFileSync(settingsFile, JSON.stringify(written));
    // POSIX entries name the sh dispatcher the daemon rewrites at boot: nothing to refresh.
    refreshClaudeTurnHooks(dir, 'linux', fresh);
    expect(readFileSync(settingsFile, 'utf8')).toBe(JSON.stringify(written));
    refreshClaudeTurnHooks(dir, 'win32', fresh);
    expect(JSON.parse(readFileSync(settingsFile, 'utf8'))).toEqual({
      model: 'x',
      hooks: {
        UserPromptSubmit: [{ hooks: [turn('start', fresh)] }],
        Stop: [{ hooks: [foreign] }, { matcher: 'm', hooks: [foreign, turn('complete', fresh)] }],
        StopFailure: [{ hooks: [turn('failed', fresh)] }],
        SessionStart: [{ hooks: [foreign] }],
      },
    });
    // An account with no turn hooks (Claude before 2.1.300) gains none.
    const bare = { hooks: { Stop: [{ hooks: [foreign] }] } };
    writeFileSync(settingsFile, JSON.stringify(bare));
    refreshClaudeTurnHooks(dir, 'win32', fresh);
    expect(JSON.parse(readFileSync(settingsFile, 'utf8'))).toEqual(bare);
    // A missing or corrupt settings file is left alone.
    writeFileSync(settingsFile, '{');
    refreshClaudeTurnHooks(dir, 'win32', fresh);
    expect(readFileSync(settingsFile, 'utf8')).toBe('{');
  });
});

/**
 * Real runs on Windows: the owner's signal server, helpers pinned exactly as
 * an owner pins them, and the commands run with no shell (exec form) or
 * through cmd.exe, Windows PowerShell 5.1 as Claude Code invokes it, and Git
 * Bash where installed. The writer's Node named in the account files is a
 * copy at another path, so the pinned Node demonstrably runs pinned helpers.
 */
// Each real run happens twice (stage 4 plan, S4-9): with the writer's Node a
// plain copy, as stage 3 wrote it, and with the stable interpreter path an
// installed home gives: the home's current junction.
for (const writer of ['copied', 'installed'] as const)
  describe.runIf(process.platform === 'win32')(
    `Windows hook commands, run for real (${writer} writer Node)`,
    () => {
      let root = '';
      let writerNode = '';
      const pinnedNode = realpathSync(process.execPath);
      const shells: HookShell[] = [
        'cmd',
        'powershell',
        ...(gitBashPath() ? (['git-bash'] as const) : []),
      ];
      const latency: Record<string, number[]> = {};
      const timed = async (
        label: string,
        run: () => Promise<{ code: number | null; stdout: string; stderr: string }>,
      ) => {
        const started = performance.now();
        const result = await run();
        (latency[label] ??= []).push(performance.now() - started);
        return result;
      };

      beforeAll(() => {
        root = mkdtempSync(join(tmpdir(), 'puddle-hook-real-'));
        if (writer === 'copied') {
          mkdirSync(join(root, 'node'));
          writerNode = join(root, 'node', 'node.exe');
          copyFileSync(process.execPath, writerNode);
          return;
        }
        // An installed home: the writer runs from one generation, and the hooks
        // name the home's `bin\current` junction instead.
        const home = join(realpathSync.native(root), 'home');
        const generation = join(home, 'bin', 'versions', '9.9.9~s49');
        mkdirSync(join(generation, 'bin'), { recursive: true });
        copyFileSync(process.execPath, join(generation, 'bin', 'node.exe'));
        symlinkSync(generation, join(home, 'bin', 'current'), 'junction');
        writerNode = stableNodePath('win32', join(generation, 'bin', 'node.exe'));
        expect(writerNode).toBe(win32.join(home, 'bin', 'current', 'bin', 'node.exe'));
      });
      afterAll(() => {
        const rows = Object.entries(latency).map(
          ([label, samples]) =>
            `${label}: median ${Math.round(samples.sort((a, b) => a - b)[samples.length >> 1]!)} ms over ${samples.length}`,
        );
        console.info(`Windows hook latency\n${rows.join('\n')}`);
        remove(root);
      });

      function account(name: string): string {
        const dir = join(root, name);
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        return dir;
      }
      function owner(name: string, sources: Record<string, string>) {
        const dir = join(root, 'owners', name);
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        return pinRuntimeAssets(dir, sources);
      }
      async function signals() {
        const nonce = `nonce-${Math.random().toString(16).slice(2)}`;
        const received: AgentSignalRequest[] = [];
        const server = new RuntimeSignals(nonce, (signal) => {
          received.push(signal);
          return true;
        });
        const url = await server.listen();
        return { nonce, url, received, close: () => server.close() };
      }
      const base = () => ({ PATH: process.env.PATH! });

      const special = "account O'Neil `whoami` $(Remove-Item x) é 漢";

      it.each(['plain-account', special])(
        'reports Claude lifecycle through the exec form (%s)',
        async (name) => {
          const dir = account(`claude-${name.length}`);
          const config = join(dir, name);
          mkdirSync(config, { mode: 0o700 });
          installStatusHooks(config);
          writeManagedHelper(
            join(config, 'puddle-signal.mjs'),
            'throw new Error("account helper ran");',
          );
          const env = owner(`claude-${name.length}`, claudeRuntimeAssets());
          const s = await signals();
          try {
            const entry = claudeHookEntry(
              config,
              'puddle-signal.mjs',
              ['lifecycle', 'session_start'],
              'win32',
              writerNode,
            );
            expect(entry.command).toBe(writerNode);
            const payload = JSON.stringify({
              session_id: 'ref-é',
              cwd: config,
              source: 'resume',
              padding: 'x'.repeat(64 * 1024),
            });
            const result = await timed('exec form', () =>
              runHook(entry, payload, {
                ...base(),
                ...env,
                PUDDLE_AGENT_SIGNAL_URL: s.url,
                PUDDLE_AGENT_SIGNAL_NONCE: s.nonce,
              }),
            );
            expect(result).toEqual({ code: 0, stdout: '', stderr: '' });
            expect(s.received).toEqual([
              {
                nonce: s.nonce,
                event: 'session_start',
                agent_session_ref: 'ref-é',
                cwd: config,
                source: 'resume',
              },
            ]);
          } finally {
            await s.close();
          }
        },
      );

      for (const shell of shells)
        it.each(['plain-account', special])(
          `reports Gemini lifecycle and keeps its {} through ${shell} (%s)`,
          async (name) => {
            const dir = account(`gemini-${shell}-${name.length}`);
            const config = join(dir, name);
            mkdirSync(config, { mode: 0o700 });
            installGeminiLifecycleHooks(config);
            const gemini = join(config, '.gemini');
            writeManagedHelper(
              join(gemini, 'puddle-signal.mjs'),
              'throw new Error("account helper ran");',
            );
            const env = owner(`gemini-${shell}-${name.length}`, geminiRuntimeAssets());
            const entry: HookEntry = managedHookEntry(
              gemini,
              'puddle-signal.mjs',
              ['session_start'],
              'win32',
              writerNode,
            );
            const plain = !entry.command.includes('-EncodedCommand');
            expect(plain).toBe(
              name === 'plain-account' && /^[A-Za-z]:[\\/][A-Za-z0-9._~\\/-]+$/.test(root),
            );
            const s = await signals();
            try {
              const result = await timed(`${plain ? 'plain' : 'encoded'} through ${shell}`, () =>
                runHook(
                  entry,
                  JSON.stringify({ session_id: 'ref', cwd: config, source: 'clear' }),
                  {
                    ...base(),
                    ...env,
                    PUDDLE_AGENT_SIGNAL_URL: s.url,
                    PUDDLE_AGENT_SIGNAL_NONCE: s.nonce,
                  },
                  shell,
                ),
              );
              expect(result.stderr).toBe('');
              expect(result.code).toBe(0);
              expect(result.stdout.replace(/\r\n/g, '\n')).toBe('{}\n');
              expect(s.received).toEqual([
                {
                  nonce: s.nonce,
                  event: 'session_start',
                  agent_session_ref: 'ref',
                  cwd: config,
                  source: 'clear',
                },
              ]);
            } finally {
              await s.close();
            }
          },
        );

      for (const shell of shells)
        it(`runs the Claude status line on its pinned helper through ${shell}`, async () => {
          const config = join(account(`status-${shell}`), special);
          mkdirSync(config, { mode: 0o700 });
          installStatusLine(config);
          writeManagedHelper(
            join(config, 'puddle-statusline.mjs'),
            'throw new Error("account helper ran");',
          );
          const env = owner(`status-${shell}`, claudeRuntimeAssets());
          const command = claudeStatusLineCommand(config, 'win32', writerNode);
          const result = await timed(`status line (encoded) through ${shell}`, () =>
            runHook(
              { command },
              JSON.stringify({
                context_window: { used_percentage: 37 },
                model: { display_name: 'Model é' },
              }),
              {
                ...base(),
                ...env,
                CLAUDE_CONFIG_DIR: config,
              },
              shell,
            ),
          );
          expect(result.stderr).toBe('');
          expect(result.code).toBe(0);
          expect(result.stdout).toContain('37%');
          expect(readLiveUsage(config)).toMatchObject({
            context_used_percentage: 37,
            model: 'Model é',
          });
        });

      it('runs the pinned helper on the pinned Node, and the account helper on the writer’s Node', async () => {
        const config = account('which-node');
        installClaudeHookDispatcher(config);
        installHookDispatcher(join(config, 'gemini'));
        const report =
          'process.stdout.write(JSON.stringify({node: process.execPath, args: process.argv.slice(2)}));';
        writeManagedHelper(
          join(config, 'puddle-signal.mjs'),
          report.replace('{node', '{account: true, node'),
        );
        writeManagedHelper(
          join(config, 'gemini', 'puddle-signal.mjs'),
          report.replace('{node', '{account: true, node'),
        );
        const env = owner('which-node', { 'puddle-signal.mjs': report });
        expect(writerNode).not.toBe(pinnedNode);
        const entries: Array<[string, HookEntry, HookShell | undefined]> = [
          [
            'exec',
            claudeHookEntry(config, 'puddle-signal.mjs', ['a', 'b c'], 'win32', writerNode),
            undefined,
          ],
          ...shells.map((shell): [string, HookEntry, HookShell] => [
            shell,
            managedHookEntry(
              join(config, 'gemini'),
              'puddle-signal.mjs',
              ['a', 'b c'],
              'win32',
              writerNode,
            ),
            shell,
          ]),
        ];
        for (const [label, entry, shell] of entries) {
          const pinned = await runHook(entry, '', { ...base(), ...env }, shell);
          expect(pinned.code, label).toBe(0);
          expect(JSON.parse(pinned.stdout), label).toEqual({
            node: pinnedNode,
            args: ['a', 'b c'],
          });
          const unowned = await runHook(entry, '', base(), shell);
          expect(unowned.code, label).toBe(0);
          expect(JSON.parse(unowned.stdout), label).toEqual({
            account: true,
            node: writerNode,
            args: ['a', 'b c'],
          });
        }
      });

      it('keeps zero versus non-zero exits through every form, and never falls back to the account helper', async () => {
        const config = account('exits');
        installClaudeHookDispatcher(config);
        const marker = join(root, 'account-helper-ran');
        writeManagedHelper(
          join(config, 'puddle-signal.mjs'),
          `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, '');`,
        );
        const fails = owner('exit-3', { 'puddle-signal.mjs': 'process.exit(3);' });
        const passes = owner('exit-0', { 'puddle-signal.mjs': 'process.exit(0);' });
        const exec = claudeHookEntry(config, 'puddle-signal.mjs', ['x'], 'win32', writerNode);
        // The status line's shell form with the signal helper: built directly, since a temporary
        // root that is not plain puts the helper name inside the encoded payload.
        const shell = {
          command: claudeShellCommand(config, 'puddle-signal.mjs', [], 'win32', writerNode),
        };
        expect(windowsShellTokens(shell.command)?.at(-1)).toBe('puddle-signal.mjs');
        expect((await runHook(exec, '', { ...base(), ...fails })).code).toBe(3);
        expect((await runHook(exec, '', { ...base(), ...passes })).code).toBe(0);
        for (const via of shells) {
          const failed = (await runHook(shell, '', { ...base(), ...fails }, via)).code;
          // An outer PowerShell -Command reports any failure as 1.
          expect(failed, via).toBe(via === 'powershell' ? 1 : 3);
          expect((await runHook(shell, '', { ...base(), ...passes }, via)).code, via).toBe(0);
        }
        for (const missing of [
          { ...fails, PUDDLE_AGENT_HELPER_DIR: join(root, 'no-helpers') },
          { ...fails, PUDDLE_AGENT_HELPER_NODE: '' },
          { ...fails, PUDDLE_AGENT_HELPER_NODE: join(root, 'no-node.exe') },
        ]) {
          expect((await runHook(exec, '', { ...base(), ...missing })).code).not.toBe(0);
          for (const via of shells)
            expect((await runHook(shell, '', { ...base(), ...missing }, via)).code, via).not.toBe(
              0,
            );
        }
        expect(existsSync(marker)).toBe(false);
      });

      it('leaves the account helpers silent without an owner environment', async () => {
        const config = account('unowned');
        installStatusHooks(config);
        installGeminiLifecycleHooks(config);
        const claude = claudeHookEntry(
          config,
          'puddle-signal.mjs',
          ['status', 'working'],
          'win32',
          writerNode,
        );
        expect(await runHook(claude, '{"session_id":"x"}', base())).toEqual({
          code: 0,
          stdout: '',
          stderr: '',
        });
        const gemini = managedHookEntry(
          join(config, '.gemini'),
          'puddle-signal.mjs',
          ['session_start'],
          'win32',
          writerNode,
        );
        for (const via of shells) {
          const result = await runHook(gemini, '{"session_id":"x"}', base(), via);
          expect(result.code, via).toBe(0);
          expect(result.stdout.replace(/\r\n/g, '\n'), via).toBe('{}\n');
        }
      });
    },
  );
