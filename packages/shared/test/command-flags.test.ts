import { describe, expect, it } from 'vitest';
import {
  commandFlagArgs,
  commandFlagsSchema,
  validateAgentCommandFlags,
} from '../src/api/agents/command-flags.js';

describe('agent command flags', () => {
  it('keeps quoted values, empty arguments and shell syntax literal', () => {
    expect(
      commandFlagArgs(
        `--disable tui_workspace --model "model name" --label '' --literal '$HOME;$(id)' a\\ b`,
      ),
    ).toEqual([
      '--disable',
      'tui_workspace',
      '--model',
      'model name',
      '--label',
      '',
      '--literal',
      '$HOME;$(id)',
      'a b',
    ]);
    expect(commandFlagArgs('  ')).toEqual([]);
  });
  it.each(['--model "unfinished', 'codex --disable tui_workspace', '--model a\0b'])(
    'rejects invalid input',
    (flags) => {
      expect(commandFlagsSchema('codex').safeParse({ flags }).success).toBe(false);
    },
  );
  it.each([
    ['codex', '--dangerously-bypass-approvals-and-sandbox'],
    ['codex', '-c sandbox_mode=danger-full-access'],
    ['codex', '-C/tmp'],
    ['claude-code', '--permission-mode=bypassPermissions'],
    ['gemini-cli', '-y'],
    ['opencode', '--session=other'],
  ])('preserves %s managed flags', (agent, source) => {
    expect(validateAgentCommandFlags(agent, commandFlagArgs(source))).toBeTruthy();
  });
});
