import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { installStatusHooks } from '../../src/agents/claude-code/hooks.js';

interface HookGroup {
  matcher?: string;
  hooks: Array<{ type: string; command: string; args?: string[] }>;
}
type Settings = { hooks?: Record<string, HookGroup[]>; [k: string]: unknown };

function dir(): string {
  return mkdtempSync(join(tmpdir(), 'puddle-claude-hooks-'));
}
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
