import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from '@puddle/shared';
import { createSubscriptionUsageProbe } from '../../../src/agents/claude-code/usage-cli.js';

/**
 * The Claude usage probe behind the account usage route (roadmap
 * responsiveness L2): a read answers from what is kept and starts at most one
 * `claude -p /usage` per account in the background. Every process here is a
 * fake `claude` on a PATH that holds nothing else, so the real binary never
 * runs. A fake that should take long waits for a file the test writes, and the
 * clock is injected, so nothing here sleeps to let time pass.
 */

const SHIM = `#!/bin/sh
printf '%s\\n' "$*" >> "$CLAUDE_CONFIG_DIR/fake-calls"
. "$CLAUDE_CONFIG_DIR/fake-claude.sh"
`;
// The PATH holds only the fake, so the wait names its sleep in full.
const BLOCKED = [
  'while [ ! -e "$CLAUDE_CONFIG_DIR/release" ]; do /bin/sleep 0.02; done',
  `printf 'Current session: 20%% used · resets 4am\\nCurrent week (all models): 35%% used\\n'`,
];

let home: string;
let bin: string;
let nextId = 9300;
const made: Account[] = [];

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'puddle-cc-usage-refresh-'));
  bin = join(home, 'bin');
  mkdirSync(bin, { mode: 0o700 });
  writeFileSync(join(bin, 'claude'), SHIM, { mode: 0o700 });
});

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

beforeEach(() => {
  vi.stubEnv('PATH', bin);
});

afterEach(() => {
  // Never leave a blocked fake behind.
  for (const target of made.splice(0)) writeFileSync(join(target.config_dir, 'release'), '');
  vi.unstubAllEnvs();
});

function account(script: string[]): Account {
  const id = nextId++;
  const dir = join(home, `account-${id}`);
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(dir, 'fake-claude.sh'), [...script, ''].join('\n'));
  const target: Account = {
    id,
    profile_id: 'fixture',
    agent_type: 'claude-code',
    label: `a${id}`,
    config_dir: dir,
    skip_permissions_default: false,
    logged_in: true,
    created_at: '2026-01-01T00:00:00Z',
  };
  made.push(target);
  return target;
}

function calls(target: Account): number {
  const file = join(target.config_dir, 'fake-calls');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').length : 0;
}

function clock(start = Date.parse('2026-12-08T10:00:00Z')) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('Claude usage probe in the background', () => {
  it('answers at once and starts one probe however many reads arrive', async () => {
    const time = clock();
    const probe = createSubscriptionUsageProbe({ now: time.now });
    const target = account(BLOCKED);
    const first = probe.read(target, { refresh: true });
    expect(first.reading).toMatchObject({ value: undefined, running: true, fresh: false });
    expect(first.settled).not.toBeNull();
    for (let i = 0; i < 20; i++) {
      const again = probe.read(target, { refresh: true });
      expect(again.reading.running).toBe(true);
      expect(again.reading.value).toBeUndefined();
    }
    await vi.waitFor(() => expect(calls(target)).toBe(1));
    writeFileSync(join(target.config_dir, 'release'), '');
    await first.settled;
    expect(calls(target)).toBe(1);
    const later = probe.read(target, { refresh: true });
    expect(later.settled).toBeNull();
    expect(later.reading).toMatchObject({ fresh: true, failed: false, running: false });
    expect(later.reading.capturedAt).toBe(time.now());
    expect(later.reading.value?.map((window) => [window.key, window.used_percentage])).toEqual([
      ['session', 20],
      ['week-all-models', 35],
    ]);
    expect(later.reading.value?.[0]?.captured_at).toBe('2026-12-08T10:00:00.000Z');
  });

  it('starts nothing when the caller does not ask for a refresh', async () => {
    const probe = createSubscriptionUsageProbe({ now: clock().now });
    const target = account(BLOCKED);
    const read = probe.read(target, { refresh: false });
    expect(read.settled).toBeNull();
    expect(read.reading.running).toBe(false);
    expect(calls(target)).toBe(0);
  });

  it('keeps a failed probe for five minutes, whatever reads arrive', async () => {
    const time = clock();
    const probe = createSubscriptionUsageProbe({ now: time.now });
    const target = account(['exit 1']);
    await probe.read(target, { refresh: true }).settled;
    expect(calls(target)).toBe(1);
    expect(probe.read(target, { refresh: false }).reading).toMatchObject({
      failed: true,
      fresh: true,
    });
    // The awaited form used by parity also answers from the kept failure.
    expect(await probe.fetch(target)).toBeNull();
    time.advance(5 * 60_000 - 1);
    expect(probe.read(target, { refresh: true }).settled).toBeNull();
    expect(await probe.fetch(target)).toBeNull();
    expect(calls(target)).toBe(1);
    time.advance(1);
    await probe.read(target, { refresh: true }).settled;
    expect(calls(target)).toBe(2);
  });

  it('counts output without windows as a failure, not as data', async () => {
    const probe = createSubscriptionUsageProbe({ now: clock().now });
    const target = account([`printf 'Total cost: $0.00\\n'`]);
    await probe.read(target, { refresh: true }).settled;
    expect(probe.read(target, { refresh: false }).reading).toMatchObject({
      value: undefined,
      failed: true,
    });
  });

  it('drops a probe result that ends after the account was cleared', async () => {
    const probe = createSubscriptionUsageProbe({ now: clock().now });
    const target = account(BLOCKED);
    const { settled } = probe.read(target, { refresh: true });
    await vi.waitFor(() => expect(calls(target)).toBe(1));
    probe.clear(target);
    writeFileSync(join(target.config_dir, 'release'), '');
    await settled;
    expect(probe.read(target, { refresh: false }).reading.value).toBeUndefined();
  });

  it('keeps a later account with the same row id apart', async () => {
    const probe = createSubscriptionUsageProbe({ now: clock().now });
    const target = account([`printf 'Current session: 20%% used\\n'`]);
    await probe.read(target, { refresh: true }).settled;
    const recreated = { ...target, created_at: '2026-02-01T00:00:00Z' };
    expect(probe.read(recreated, { refresh: false }).reading.value).toBeUndefined();
  });
});
