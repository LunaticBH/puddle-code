import { describe, expect, it } from 'vitest';
import type { WindowsProcess } from '@puddle/shared/node/platform';
import { defaultAdapters } from '../../src/agents/defaults.js';
import { windowsProcessSnapshot } from '../../src/pty/foreground-process.js';
import { TerminalAgentMonitor } from '../../src/sessions/terminal-agent-monitor.js';

/**
 * Foreground agent recognition from Windows process tables (stage 3, S3-4),
 * on every OS: each table is injected, read the way a Windows owner reads the
 * real one (windowsProcessSnapshot, which gives each process `ps args`-shaped
 * text), and judged by the five real adapters through TerminalAgentMonitor.
 * The launch chains are the install shapes each CLI documents for Windows:
 * Claude Code's native `claude.exe` and its npm `claude.cmd`, npm's
 * `codex.cmd` starting `codex.js` and then the vendored `codex.exe`, npm's
 * `gemini.cmd` starting `dist/index.js` (0.73.0: `bundle/gemini.js`), and OpenCode through npm or as a
 * native executable, and Antigravity's `agy.exe` (or its `agy.cmd` shim) and
 * the downloaded `cli_windows_x64.exe`/`cli_windows_arm64.exe` (K23). How the real CLIs lay themselves out on Windows is a
 * manual check (plan section 4); these tables pin what Puddle recognises.
 */

const SHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const NODE = 'C:\\Program Files\\nodejs\\node.exe';
const NPM = "C:\\Users\\O'Neil Smith\\AppData\\Roaming\\npm";

interface Step {
  name: string;
  commandLine: string | null;
}

/** A shell root (pid 100) and `chain` below it, each the previous one's child. */
function table(chain: Step[]): WindowsProcess[] {
  const rows: WindowsProcess[] = [
    {
      pid: 100,
      ppid: 1,
      name: 'powershell.exe',
      command: 'powershell',
      commandLine: `"${SHELL}" -NoLogo`,
      createdAtMs: 1_000,
    },
  ];
  chain.forEach((step, index) => {
    rows.push({
      pid: 101 + index,
      ppid: 100 + index,
      name: step.name,
      command: step.name.replace(/\.exe$/i, '').toLowerCase(),
      commandLine: step.commandLine,
      createdAtMs: 1_100 + index * 100,
    });
  });
  return rows;
}

async function recognise(chain: Step[]): Promise<string | null> {
  const entries = windowsProcessSnapshot(table(chain));
  const monitor = new TerminalAgentMonitor({
    targets: () => [{ session: 's', runtime: 'r', pid: 100 }],
    adapters: defaultAdapters,
    snapshot: () => Promise.resolve(entries),
    changed: () => undefined,
    intervalMs: 60_000,
    platform: 'win32',
  });
  try {
    await monitor.refresh();
    return monitor.get('s', 'r');
  } finally {
    monitor.dispose();
  }
}

const cmdShim = (script: string): Step => ({
  name: 'cmd.exe',
  commandLine: `C:\\Windows\\system32\\cmd.exe /d /s /c ""${NPM}\\${script}" --resume x"`,
});
const node = (script: string, rest = ''): Step => ({
  name: 'node.exe',
  commandLine: `"${NODE}"  "${NPM}\\node_modules\\${script}"${rest}`,
});

describe('Windows agent recognition', () => {
  it.each<[string, Step[], string]>([
    [
      'the native claude.exe',
      [{ name: 'claude.exe', commandLine: 'C:\\Users\\a\\.local\\bin\\claude.exe --resume ref' }],
      'claude-code',
    ],
    [
      'an upper-case CLAUDE.EXE image',
      [{ name: 'CLAUDE.EXE', commandLine: '"C:\\Users\\a\\.local\\bin\\CLAUDE.EXE"' }],
      'claude-code',
    ],
    [
      'claude.exe whose command line Windows withholds',
      [{ name: 'claude.exe', commandLine: null }],
      'claude-code',
    ],
    [
      'npm claude.cmd starting node cli.js',
      [cmdShim('claude.cmd'), node('@anthropic-ai\\claude-code\\cli.js', ' --session-id x')],
      'claude-code',
    ],
    [
      'claude.ps1 run in the shell itself, starting node cli.js',
      [node('@anthropic-ai\\claude-code\\cli.js')],
      'claude-code',
    ],
    [
      'npm codex.cmd starting codex.js and then the vendored codex.exe',
      [
        cmdShim('codex.cmd'),
        node('@openai\\codex\\bin\\codex.js'),
        {
          name: 'codex.exe',
          commandLine: `"${NPM}\\node_modules\\@openai\\codex\\vendor\\x86_64-pc-windows-msvc\\codex\\codex.exe"`,
        },
      ],
      'codex',
    ],
    [
      'a standalone codex.exe',
      [{ name: 'codex.exe', commandLine: 'C:\\tools\\codex.exe' }],
      'codex',
    ],
    [
      'npm gemini.cmd starting dist/index.js, which restarts itself',
      [
        cmdShim('gemini.cmd'),
        node('@google\\gemini-cli\\dist\\index.js'),
        node('@google\\gemini-cli\\dist\\index.js'),
      ],
      'gemini-cli',
    ],
    [
      'npm gemini.cmd of 0.73.0 starting its one bundle, bundle/gemini.js (K22)',
      [
        cmdShim('gemini.cmd'),
        node('@google\\gemini-cli\\bundle\\gemini.js'),
        node('@google\\gemini-cli\\bundle\\gemini.js'),
      ],
      'gemini-cli',
    ],
    [
      'npm opencode.cmd starting bin/opencode and then the native opencode.exe',
      [
        cmdShim('opencode.cmd'),
        node('opencode-ai\\bin\\opencode'),
        {
          name: 'opencode.exe',
          commandLine: `"${NPM}\\node_modules\\opencode-windows-x64\\bin\\opencode.exe"`,
        },
      ],
      'opencode',
    ],
    [
      'a native opencode.exe behind a package manager shim',
      [
        { name: 'opencode.exe', commandLine: 'C:\\Users\\a\\scoop\\shims\\opencode.exe' },
        { name: 'opencode.exe', commandLine: 'C:\\Users\\a\\scoop\\apps\\opencode\\opencode.exe' },
      ],
      'opencode',
    ],
    [
      'agy.exe on PATH (K23)',
      [{ name: 'agy.exe', commandLine: 'C:\\tools\\agy\\agy.exe --conversation x' }],
      'antigravity',
    ],
    [
      'an agy.cmd shim starting agy.exe (K23)',
      [
        {
          name: 'cmd.exe',
          commandLine: 'C:\\Windows\\system32\\cmd.exe /d /s /c ""C:\\tools\\agy.cmd""',
        },
        { name: 'agy.exe', commandLine: '"C:\\tools\\agy\\agy.exe"' },
      ],
      'antigravity',
    ],
    [
      'the downloaded cli_windows_x64.exe, run under its own name (K23)',
      [{ name: 'cli_windows_x64.exe', commandLine: '"C:\\Downloads\\cli_windows_x64.exe" -i go' }],
      'antigravity',
    ],
    [
      'cli_windows_arm64.exe whose command line Windows withholds (K23)',
      [{ name: 'cli_windows_arm64.exe', commandLine: null }],
      'antigravity',
    ],
    [
      'agy.exe while a tool it started runs (K23)',
      [
        { name: 'agy.exe', commandLine: 'agy.exe' },
        { name: 'git.exe', commandLine: 'git.exe status' },
      ],
      'antigravity',
    ],
  ])('recognises %s', async (_label, chain, agent) => {
    expect(await recognise(chain)).toBe(agent);
  });

  it.each<[string, Step[]]>([
    ['a shell alone', []],
    ['an agent name only in the arguments', [node('..\\work\\server.js', ' --prompt claude')]],
    ['node -e naming an agent', [{ name: 'node.exe', commandLine: `"${NODE}" -e claude` }]],
    ['cmd.exe /c naming an agent', [{ name: 'cmd.exe', commandLine: 'cmd.exe /c claude' }]],
    ['an editor opening claude.md', [{ name: 'vim.exe', commandLine: 'vim.exe claude.md' }]],
    ['node naming agy in its arguments', [node('..\\work\\server.js', ' agy -i go')]],
  ])('does not infer an agent from %s', async (_label, chain) => {
    expect(await recognise(chain)).toBeNull();
  });

  it('keeps the plain terminal glyph when two agents run side by side', async () => {
    const entries = windowsProcessSnapshot([
      ...table([{ name: 'claude.exe', commandLine: 'claude.exe' }]),
      {
        pid: 120,
        ppid: 100,
        name: 'codex.exe',
        command: 'codex',
        commandLine: 'codex.exe',
        createdAtMs: 1_500,
      },
    ]);
    const monitor = new TerminalAgentMonitor({
      targets: () => [{ session: 's', runtime: 'r', pid: 100 }],
      adapters: defaultAdapters,
      snapshot: () => Promise.resolve(entries),
      changed: () => undefined,
      intervalMs: 60_000,
      platform: 'win32',
    });
    try {
      await monitor.refresh();
      expect(monitor.get('s', 'r')).toBeNull();
    } finally {
      monitor.dispose();
    }
  });
});
