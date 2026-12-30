import { describe, expect, it } from 'vitest';
import { RUNTIME_PROTOCOL_VERSION, type RuntimeProviderLaunch } from '@puddle/shared';
import { ApiError } from '../../../src/http/errors.js';
import {
  COMMAND_ARGS_RUNTIME,
  providerCommandArgs,
} from '../../../src/runtime/lifecycle/command-flags.js';

/**
 * Runtime 1.4 (upstream merge plan 2.4): upstream's 1.3 `command_args` plus
 * the fork's 1.3. A pre-merge fork runtime is 1.3 too but its strict launch
 * schema has no `command_args`, so stored flags need 1.4. The built-in Codex
 * default goes only to a 1.4 runtime, so a Codex launch on an older selected
 * runtime still starts.
 */
const provider = (command_args?: string[]): RuntimeProviderLaunch => ({
  id: 'codex',
  config_dir: '/acct',
  mode: 'interactive',
  skip_permissions: false,
  ...(command_args === undefined ? {} : { command_args }),
});
const at = (minor: number) => ({ protocol: { major: 1, minor } });
const BUILTIN = ['--disable', 'tui_workspace'];

describe('command flags against the selected runtime', () => {
  it('this build speaks the protocol that takes them', () => {
    expect(RUNTIME_PROTOCOL_VERSION).toEqual(COMMAND_ARGS_RUNTIME);
    expect(COMMAND_ARGS_RUNTIME).toEqual({ major: 1, minor: 4 });
  });

  it('passes every argument to a 1.4 runtime, the built-in default included', () => {
    expect(providerCommandArgs(provider(BUILTIN), 2, at(4))).toEqual(provider(BUILTIN));
    expect(providerCommandArgs(provider(['--x', ...BUILTIN]), 0, at(5))).toEqual(
      provider(['--x', ...BUILTIN]),
    );
  });

  it('drops only the built-in default for a 1.3 runtime, and the launch goes on', () => {
    const result = providerCommandArgs(provider(BUILTIN), 2, at(3));
    expect(result).toEqual(provider());
    expect(result).not.toHaveProperty('command_args');
  });

  it('refuses stored flags for a 1.3 runtime with a clear message', () => {
    for (const [args, builtin] of [
      [['--verbose'], 0],
      [[...BUILTIN, '--verbose'], 2],
      [BUILTIN, 0],
    ] as const) {
      let error: unknown;
      try {
        providerCommandArgs(provider([...args]), builtin, at(3));
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe('command_flags_unsupported');
      expect((error as ApiError).message).toMatch(/protocol 1\.4/);
    }
  });

  it('leaves a launch without flags alone', () => {
    expect(providerCommandArgs(provider(), 0, at(2))).toEqual(provider());
    expect(providerCommandArgs(undefined, 0, at(2))).toBeUndefined();
  });
});
