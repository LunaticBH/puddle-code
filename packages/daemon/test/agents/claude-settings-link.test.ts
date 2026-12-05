import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Account } from '@puddle/shared';
import { claudeCode } from '../../src/agents/claude-code/index.js';

/**
 * A user's settings.json is often a symlink into a dotfiles repository (GNU
 * stow, chezmoi). Importing such a config directory must work, and Puddle must
 * never write through the link into the user's own file.
 */

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function dotfiles(content: string): string {
  const dir = tempDir('puddle-dotfiles-');
  const file = join(dir, 'settings.json');
  writeFileSync(file, content);
  return file;
}

function account(configDir: string): Account {
  return {
    id: 1,
    profile_id: 'fixture',
    agent_type: 'claude-code',
    label: 'fixture',
    config_dir: configDir,
    skip_permissions_default: false,
    logged_in: false,
    created_at: '2026-01-01T00:00:00Z',
  };
}

function expectRegularSettings(configDir: string): Record<string, unknown> {
  const file = join(configDir, 'settings.json');
  expect(lstatSync(file).isSymbolicLink()).toBe(false);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
}

describe('Claude settings.json symlinks', () => {
  it('imports a config directory whose settings.json is a symlink, leaving the target alone', async () => {
    const original = `${JSON.stringify({ theme: 'dark' })}\n`;
    const target = dotfiles(original);
    const source = tempDir('puddle-import-source-');
    symlinkSync(target, join(source, 'settings.json'));
    const configDir = tempDir('puddle-import-dest-');

    await claudeCode.importConfigDir!(source, configDir);

    const settings = expectRegularSettings(configDir);
    expect(settings['theme']).toBe('dark');
    expect(settings['statusLine']).toBeDefined();
    expect(settings['hooks']).toBeDefined();
    expect(readFileSync(target, 'utf8')).toBe(original);
  });

  it('imports a config directory whose settings.json link is dangling', async () => {
    const source = tempDir('puddle-import-source-');
    symlinkSync(join(source, 'missing.json'), join(source, 'settings.json'));
    const configDir = tempDir('puddle-import-dest-');

    await claudeCode.importConfigDir!(source, configDir);

    expect(expectRegularSettings(configDir)['hooks']).toBeDefined();
  });

  it('repairs an already imported account at reconcile without touching the target', () => {
    const original = `${JSON.stringify({ model: 'opus' })}\n`;
    const target = dotfiles(original);
    const configDir = tempDir('puddle-account-');
    symlinkSync(target, join(configDir, 'settings.json'));

    claudeCode.reconcileConfigDir!(account(configDir));

    const settings = expectRegularSettings(configDir);
    expect(settings['model']).toBe('opus');
    expect(settings['hooks']).toBeDefined();
    expect(readFileSync(target, 'utf8')).toBe(original);
  });

  it('refuses a settings.json link to something other than a regular file', () => {
    const configDir = tempDir('puddle-account-');
    const elsewhere = tempDir('puddle-elsewhere-');
    mkdirSync(join(elsewhere, 'nested'));
    symlinkSync(join(elsewhere, 'nested'), join(configDir, 'settings.json'));

    expect(() => claudeCode.reconcileConfigDir!(account(configDir))).toThrow(/settings\.json/);
    expect(lstatSync(join(configDir, 'settings.json')).isSymbolicLink()).toBe(true);
  });
});
