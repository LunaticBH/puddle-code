import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { installClaudeTurnHooks } from '../../src/agents/claude-code/control.js';
import { installStatusHooks } from '../../src/agents/claude-code/hooks.js';
import { installStatusLine } from '../../src/agents/claude-code/statusline.js';

interface HookGroup {
  matcher?: string;
  hooks: Array<{ type: string; command: string; args?: string[] }>;
}
type Settings = { hooks?: Record<string, HookGroup[]>; [k: string]: unknown };

function dir(): string {
  return mkdtempSync(join(tmpdir(), 'puddle-claude-hooks-'));
}
/** A hook's whole invocation: the command, then any exec-form arguments (Windows). */
const hookText = (h: HookGroup['hooks'][number]) => [h.command, ...(h.args ?? [])].join(' ');
const runsSignal = (h: HookGroup['hooks'][number]) =>
  [h.command, ...(h.args ?? [])].some((part) => part.includes('puddle-signal.mjs'));
function readSettings(configDir: string): Settings {
  return JSON.parse(readFileSync(join(configDir, 'settings.json'), 'utf8')) as Settings;
}

describe('installStatusHooks', () => {
  it('registers status and lifecycle signal hooks and writes the helper', () => {
    const configDir = dir();
    installStatusHooks(configDir);
    const s = readSettings(configDir);
    expect(Object.keys(s.hooks ?? {}).sort()).toEqual([
      'Notification',
      'PreToolUse',
      'SessionEnd',
      'SessionStart',
      'Stop',
      'UserPromptSubmit',
    ]);
    // Notification carries one group per matcher; both flag waiting_input.
    expect(s.hooks!['Notification']!.map((g) => g.matcher).sort()).toEqual([
      'idle_prompt',
      'permission_prompt',
    ]);
    if (process.platform === 'win32') {
      // Exec form: Claude spawns the writer's Node on the dispatcher, no shell.
      const entry = (...args: string[]) => ({
        type: 'command',
        command: process.execPath,
        args: [join(configDir, 'puddle-claude-hooks-v2.mjs'), 'puddle-signal.mjs', ...args],
      });
      expect(s.hooks!['Stop']![0]!.hooks[0]).toEqual(entry('status', 'waiting_input'));
      expect(s.hooks!['PreToolUse']![0]!.hooks[0]).toEqual(entry('status', 'working'));
      expect(s.hooks!['SessionStart']![0]!.hooks[0]).toEqual(entry('lifecycle', 'session_start'));
    } else {
      expect(s.hooks!['Stop']![0]!.hooks[0]!.command).toContain('puddle-signal.mjs');
      expect(s.hooks!['Stop']![0]!.hooks[0]!.command).toMatch(/'status' 'waiting_input'$/);
      expect(s.hooks!['PreToolUse']![0]!.hooks[0]!.command).toMatch(/'status' 'working'$/);
      expect(s.hooks!['SessionStart']![0]!.hooks[0]!.command).toMatch(
        /'lifecycle' 'session_start'$/,
      );
    }
    expect(readFileSync(join(configDir, 'puddle-signal.mjs'), 'utf8')).toContain(
      'PUDDLE_AGENT_SIGNAL_URL',
    );
  });

  it('is idempotent and preserves foreign hooks and settings', () => {
    const configDir = dir();
    writeFileSync(
      join(configDir, 'settings.json'),
      JSON.stringify({
        statusLine: { type: 'command', command: 'my-own-statusline' },
        hooks: {
          Stop: [{ hooks: [{ type: 'command', command: 'my-own-stop-hook' }] }],
        },
      }),
    );
    installStatusHooks(configDir);
    installStatusHooks(configDir); // double install must not duplicate
    const s = readSettings(configDir);
    expect(s['statusLine']).toEqual({ type: 'command', command: 'my-own-statusline' });
    const stop = s.hooks!['Stop']!;
    expect(stop.filter((g) => g.hooks[0]!.command === 'my-own-stop-hook')).toHaveLength(1);
    expect(stop.filter((g) => runsSignal(g.hooks[0]!))).toHaveLength(1);
    expect(s.hooks!['Notification']).toHaveLength(2);
  });

  it('replaces the earlier Windows port exec-form entries rather than adding beside them', () => {
    const configDir = dir();
    const fork = {
      type: 'command',
      command: process.execPath,
      args: [join(configDir, 'puddle-signal.mjs'), 'status', 'waiting_input'],
    };
    writeFileSync(
      join(configDir, 'settings.json'),
      JSON.stringify({ hooks: { Stop: [{ hooks: [fork] }] } }),
    );
    installStatusHooks(configDir);
    const stop = readSettings(configDir).hooks!['Stop']!;
    expect(stop).toHaveLength(1);
    expect(stop[0]!.hooks[0]).not.toEqual(fork);
    expect(runsSignal(stop[0]!.hooks[0]!)).toBe(true);
  });
});

describe('settings.json writers', () => {
  type Writer = (configDir: string) => void;
  const writers: Array<[string, Writer]> = [
    ['installStatusHooks', installStatusHooks],
    ['installStatusLine', installStatusLine],
    ['installClaudeTurnHooks', installClaudeTurnHooks],
  ];

  for (const [name, write] of writers) {
    it(`${name} replaces settings.json atomically and keeps unknown keys`, () => {
      const configDir = dir();
      const file = join(configDir, 'settings.json');
      writeFileSync(file, JSON.stringify({ theme: 'dark', hooks: {} }));
      const before = statSync(file).ino;
      write(configDir);
      expect(statSync(file).ino).not.toBe(before);
      expect(readSettings(configDir)['theme']).toBe('dark');
      expect(readdirSync(configDir).filter((entry) => entry.endsWith('.tmp'))).toEqual([]);
    });

    it(`${name} never writes through a symlinked settings.json`, () => {
      const configDir = dir();
      const outside = join(dir(), 'settings.json');
      writeFileSync(outside, '{"theme":"dark"}\n');
      symlinkSync(outside, join(configDir, 'settings.json'));
      expect(() => write(configDir)).toThrow();
      expect(readFileSync(outside, 'utf8')).toBe('{"theme":"dark"}\n');
    });
  }

  it('installStatusHooks and installStatusLine still replace a corrupt file with their own keys', () => {
    const configDir = dir();
    writeFileSync(join(configDir, 'settings.json'), '{ not json');
    installStatusHooks(configDir);
    expect(readSettings(configDir).hooks?.['Stop']).toHaveLength(1);
    writeFileSync(join(configDir, 'settings.json'), '{ not json');
    installStatusLine(configDir);
    expect(readSettings(configDir)['statusLine']).toMatchObject({ type: 'command' });
  });

  it('installClaudeTurnHooks aborts on a corrupt file and leaves it unchanged', () => {
    const configDir = dir();
    writeFileSync(join(configDir, 'settings.json'), '{ not json');
    expect(() => installClaudeTurnHooks(configDir)).toThrow();
    expect(readFileSync(join(configDir, 'settings.json'), 'utf8')).toBe('{ not json');
  });

  it('installClaudeTurnHooks adds its hooks when settings.json has none yet', () => {
    const configDir = dir();
    writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ theme: 'dark' }));
    installClaudeTurnHooks(configDir);
    const s = readSettings(configDir);
    expect(s['theme']).toBe('dark');
    expect(hookText(s.hooks!['StopFailure']![0]!.hooks[0]!)).toContain('puddle-turn.mjs');
  });

  it('installClaudeTurnHooks after installStatusHooks keeps both sets of hooks', () => {
    const configDir = dir();
    installStatusHooks(configDir);
    installStatusLine(configDir);
    installClaudeTurnHooks(configDir);
    const s = readSettings(configDir);
    const stop = s.hooks!['Stop']!.map((g) => hookText(g.hooks[0]!));
    expect(stop.some((c) => c.includes('puddle-signal.mjs'))).toBe(true);
    expect(stop.some((c) => c.includes('puddle-turn.mjs'))).toBe(true);
    expect(s['statusLine']).toMatchObject({ type: 'command' });
  });
});
