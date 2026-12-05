import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Account } from '@puddle/shared';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { claudeSettingProblem } from '../../src/agents/claude-code/settings-rules.js';

/**
 * Every account of a profile reads one shared conversation store, so Claude's
 * own transcript sweep in any account deletes the shared copy. Puddle raises
 * each account's `cleanupPeriodDays` to the profile's retention floor and never
 * lowers a higher value.
 */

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

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'puddle-cc-retention-'));
}

function writeSettings(dir: string, settings: unknown): void {
  writeFileSync(join(dir, 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`);
}

function readSettings(dir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as Record<string, unknown>;
}

function applyFloor(dir: string, days: number): void {
  claudeCode.applyTranscriptRetention!(account(dir), days);
}

describe('Claude transcript retention floor', () => {
  it('adds cleanupPeriodDays to a fresh config dir and keeps the status line and hooks', () => {
    const dir = tempDir();
    claudeCode.prepareConfigDir!(dir);
    applyFloor(dir, 3650);
    const settings = readSettings(dir);
    expect(settings['cleanupPeriodDays']).toBe(3650);
    expect(settings['statusLine']).toBeDefined();
    expect(Object.keys(settings['hooks'] as object)).toContain('Stop');
  });

  it('raises a lower value and keeps every other key', () => {
    const dir = tempDir();
    writeSettings(dir, { cleanupPeriodDays: 30, theme: 'dark' });
    applyFloor(dir, 3650);
    expect(readSettings(dir)).toEqual({ cleanupPeriodDays: 3650, theme: 'dark' });
  });

  it('leaves a higher value alone without rewriting the file', () => {
    const dir = tempDir();
    const original = `${JSON.stringify({ cleanupPeriodDays: 99999 })}\n`;
    writeFileSync(join(dir, 'settings.json'), original);
    applyFloor(dir, 3650);
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe(original);
  });

  it('leaves a whole number above the safe integer range alone', () => {
    const dir = tempDir();
    const original = '{"cleanupPeriodDays":10000000000000000}\n';
    writeFileSync(join(dir, 'settings.json'), original);
    applyFloor(dir, 3650);
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe(original);
  });

  it('uses the profile floor it is given', () => {
    const dir = tempDir();
    writeSettings(dir, { cleanupPeriodDays: 3650 });
    applyFloor(dir, 5000);
    expect(readSettings(dir)['cleanupPeriodDays']).toBe(5000);
  });

  it('replaces a value Claude would refuse, since one refused key disables the whole file', () => {
    for (const bad of [0, -5, '9000', 4000.5, null]) {
      const dir = tempDir();
      writeSettings(dir, { cleanupPeriodDays: bad });
      applyFloor(dir, 3650);
      expect(readSettings(dir)['cleanupPeriodDays']).toBe(3650);
    }
  });

  it('refuses a floor Claude would refuse and writes nothing', () => {
    const dir = tempDir();
    writeSettings(dir, { cleanupPeriodDays: 30 });
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      expect(() => applyFloor(dir, bad)).toThrow(/cleanupPeriodDays/);
    }
    expect(readSettings(dir)['cleanupPeriodDays']).toBe(30);
  });

  it('aborts on a corrupt settings.json without changing it', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'settings.json'), '{"cleanupPeriodDays": 30, "secret');
    expect(() => applyFloor(dir, 3650)).toThrow(/not a valid JSON object/);
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe(
      '{"cleanupPeriodDays": 30, "secret',
    );
  });

  it('still ends with the floor after the boot reconcile repairs a corrupt file', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'settings.json'), '{ not json');
    claudeCode.reconcileConfigDir!(account(dir));
    applyFloor(dir, 3650);
    const settings = readSettings(dir);
    expect(settings['cleanupPeriodDays']).toBe(3650);
    expect(settings['statusLine']).toBeDefined();
    expect(settings['hooks']).toBeDefined();
  });

  it('raises a low value an imported config dir brought along', async () => {
    const source = tempDir();
    writeSettings(source, { cleanupPeriodDays: 7, model: 'opus' });
    const dir = tempDir();
    await claudeCode.importConfigDir!(source, dir);
    applyFloor(dir, 3650);
    const settings = readSettings(dir);
    expect(settings['cleanupPeriodDays']).toBe(3650);
    expect(settings['model']).toBe('opus');
    expect(readSettings(source)['cleanupPeriodDays']).toBe(7);
  });

  it('never writes through a symlinked settings.json', () => {
    const outside = tempDir();
    writeSettings(outside, { cleanupPeriodDays: 30 });
    const dir = tempDir();
    symlinkSync(join(outside, 'settings.json'), join(dir, 'settings.json'));
    expect(() => applyFloor(dir, 3650)).toThrow(/symlink/);
    expect(readSettings(outside)['cleanupPeriodDays']).toBe(30);
  });
});

describe('Claude settings value rules', () => {
  it('knows the cleanupPeriodDays range Claude 2.1.303 accepts', () => {
    for (const ok of [1, 30, 3650, 99999999999]) {
      expect(claudeSettingProblem('cleanupPeriodDays', ok)).toBeNull();
    }
    for (const bad of [0, -1, '30', 1.5, null, undefined, Number.POSITIVE_INFINITY]) {
      expect(claudeSettingProblem('cleanupPeriodDays', bad)).toEqual(expect.any(String));
    }
  });

  it('reports an unknown key as not validated', () => {
    expect(claudeSettingProblem('someFutureKey', 1)).toBeUndefined();
  });
});
