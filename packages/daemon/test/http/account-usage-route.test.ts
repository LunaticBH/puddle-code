import { mkdirSync, mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  accountUsageSchema,
  profileSettingsSchema,
  type Account,
  type AccountUsage,
} from '@puddle/shared';
import type { AgentAdapter, AgentUsage, SubscriptionUsageRead } from '../../src/agents/adapter.js';
import { accountUsageReads, loginChanged } from '../../src/agents/accounts/usage-reads.js';
import { BackgroundRefresh } from '../../src/agents/background-refresh.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { createSubscriptionUsageProbe } from '../../src/agents/claude-code/usage-cli.js';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { accountRoutes } from '../../src/http/routes/accounts.js';
import type { ConversationCatalogue } from '../../src/sessions/conversation-catalogue.js';
import { fixture, type Fixture } from '../helpers/daemon-fixtures.js';

/**
 * GET /api/accounts/:id/usage answers at once (roadmap responsiveness L2,
 * budget: under 200 ms with a `claude` that takes seconds). The subscription
 * windows and the history totals come from what the daemon last read, with
 * their age, and a stale value starts one background read per account. Its
 * result reaches the browser through the account change event, and the next
 * read carries it. Slow work here waits on a file or a promise the test
 * controls, and the clock is injected: nothing sleeps to let time pass.
 */

const BUDGET_MS = 200;
const catalogue = {
  reconcileWatchers: () => {},
  refreshProject: () => {},
} as unknown as ConversationCatalogue;

let fx: Fixture;
let shimHome: string;
let bin: string;
let labels = 0;
const released: string[] = [];

beforeAll(() => {
  fx = fixture();
  shimHome = mkdtempSync(join(tmpdir(), 'puddle-usage-route-'));
  bin = join(shimHome, 'bin');
  mkdirSync(bin, { mode: 0o700 });
  // A fake claude on a PATH that holds nothing else: the real binary never runs.
  writeFileSync(
    join(bin, 'claude'),
    `#!/bin/sh
printf '%s\\n' "$*" >> "$CLAUDE_CONFIG_DIR/fake-calls"
. "$CLAUDE_CONFIG_DIR/fake-claude.sh"
`,
    { mode: 0o700 },
  );
});

afterAll(() => {
  rmSync(shimHome, { recursive: true, force: true });
});

beforeEach(() => {
  vi.stubEnv('PATH', bin);
});

afterEach(() => {
  for (const dir of released.splice(0)) writeFileSync(join(dir, 'release'), '');
  vi.unstubAllEnvs();
});

function clock(start = Date.parse('2026-12-08T10:00:00Z')) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => (resolve = res));
  return { promise, resolve };
}

function app(
  adapter: AgentAdapter,
  options: {
    now?: () => number;
    refreshed?: (account: Account) => void;
    historyFirstWaitMs?: number;
  } = {},
) {
  const routes = new Hono();
  routes.route(
    '/api/accounts',
    accountRoutes({
      ...fx.stores,
      ...fx,
      catalogue,
      adapters: new AdapterRegistry([adapter]),
      ...(options.now ? { now: options.now } : {}),
      ...(options.refreshed ? { usageRefreshed: options.refreshed } : {}),
      ...(options.historyFirstWaitMs !== undefined
        ? { historyFirstWaitMs: options.historyFirstWaitMs }
        : {}),
    }),
  );
  return routes;
}

/** The Claude adapter with its own usage probe on the test's clock: the same code, a known time. */
function claudeWith(time: ReturnType<typeof clock>): AgentAdapter {
  const probe = createSubscriptionUsageProbe({ now: time.now });
  return {
    ...claudeCode,
    subscriptionUsage: (account) => probe.fetch(account),
    readSubscriptionUsage: (account, options) => probe.read(account, options),
    clearAccountCaches: (account) => probe.clear(account),
  };
}

function claudeAccount(script: string[], loggedIn = true): Account {
  const label = `usage-${++labels}`;
  const dir = fx.paths.accountConfigDir(fx.ids.profile, 'claude-code', label);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ cleanupPeriodDays: 4000 }));
  writeFileSync(join(dir, 'fake-claude.sh'), [...script, ''].join('\n'));
  released.push(dir);
  const account = fx.stores.accounts.create({
    profile_id: fx.ids.profile,
    agent_type: 'claude-code',
    label,
    config_dir: dir,
    skip_permissions_default: false,
  });
  fx.stores.accounts.setLoggedIn(account.id, loggedIn);
  return fx.stores.accounts.get(account.id);
}

function calls(account: Account): number {
  const file = join(account.config_dir, 'fake-calls');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').length : 0;
}

async function timedRead(routes: Hono, account: Account) {
  const started = performance.now();
  const response = await routes.request(`/api/accounts/${account.id}/usage`);
  const elapsed = performance.now() - started;
  expect(response.status).toBe(200);
  return { usage: accountUsageSchema.parse(await response.json()) as AccountUsage, elapsed };
}

describe('account usage with a slow claude', () => {
  it('answers within the budget, starts one probe, and carries the windows once it ends', async () => {
    const time = clock();
    const refreshed: Account[] = [];
    const settled = gate<void>();
    const routes = app(claudeWith(time), {
      now: time.now,
      refreshed: (account) => {
        refreshed.push(account);
        settled.resolve();
      },
    });
    const account = claudeAccount([
      // The PATH holds only the fake, so the wait names its sleep in full.
      'while [ ! -e "$CLAUDE_CONFIG_DIR/release" ]; do /bin/sleep 0.02; done',
      `printf 'Current session: 20%% used · resets 4am\\nCurrent week (all models): 35%% used\\n'`,
    ]);
    // Nothing starts before a reader asks.
    expect(calls(account)).toBe(0);

    const reads = await Promise.all(Array.from({ length: 10 }, () => timedRead(routes, account)));
    const times = reads.map(({ elapsed }) => Math.round(elapsed));
    console.info(`usage reads with claude blocked, ms: ${times.join(' ')}`);
    for (const { usage, elapsed } of reads) {
      expect(elapsed).toBeLessThan(BUDGET_MS);
      expect(usage.subscription).toBeNull();
      expect(usage.subscription_state).toBe('refreshing');
      expect(usage.session_count).toBe(0);
    }
    await vi.waitFor(() => expect(calls(account)).toBe(1));

    writeFileSync(join(account.config_dir, 'release'), '');
    await settled.promise;
    expect(refreshed.map((a) => a.id)).toEqual([account.id]);

    const { usage, elapsed } = await timedRead(routes, account);
    expect(elapsed).toBeLessThan(BUDGET_MS);
    expect(usage.subscription_state).toBe('current');
    expect(usage.subscription).toEqual({
      windows: [
        { key: 'session', label: 'session', used_percentage: 20, resets: '4am' },
        { key: 'week-all-models', label: 'week (all models)', used_percentage: 35, resets: null },
      ],
      captured_at: '2026-12-08T10:00:00.000Z',
    });
    expect(calls(account)).toBe(1);
    expect(refreshed).toHaveLength(1);
  });

  it('starts no probe for a logged-out account and says nothing about windows', async () => {
    const time = clock();
    const routes = app(claudeWith(time), { now: time.now });
    const account = claudeAccount(['exit 1'], false);
    const { usage } = await timedRead(routes, account);
    expect(usage.subscription).toBeNull();
    expect(usage.subscription_state).toBeUndefined();
    expect(calls(account)).toBe(0);
  });

  it('keeps a failed probe five minutes and reports the windows unavailable meanwhile', async () => {
    const time = clock();
    let settled = gate<void>();
    const routes = app(claudeWith(time), { now: time.now, refreshed: () => settled.resolve() });
    const account = claudeAccount(['exit 1']);
    expect((await timedRead(routes, account)).usage.subscription_state).toBe('refreshing');
    await settled.promise;
    settled = gate<void>();
    expect((await timedRead(routes, account)).usage.subscription_state).toBe('unavailable');
    time.advance(5 * 60_000 - 1);
    expect((await timedRead(routes, account)).usage.subscription_state).toBe('unavailable');
    expect(calls(account)).toBe(1);
    time.advance(1);
    expect((await timedRead(routes, account)).usage.subscription_state).toBe('refreshing');
    await settled.promise;
    expect(calls(account)).toBe(2);
  });
});

describe('a changed login', () => {
  it('drops the windows the old login read, then announces the change', async () => {
    const order: string[] = [];
    const adapter: AgentAdapter = {
      ...claudeCode,
      clearAccountCaches: (account) => order.push(`clear ${account.id}`),
    };
    const handler = loginChanged(new AdapterRegistry([adapter]), (account) =>
      order.push(`announce ${account.id}`),
    );
    const account = { ...claudeAccount(['exit 1']), logged_in: false };
    handler(account);
    expect(order).toEqual([`clear ${account.id}`, `announce ${account.id}`]);
  });

  it('still announces when the agent is no longer registered', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const seen: number[] = [];
      const handler = loginChanged(new AdapterRegistry([]), (account) => seen.push(account.id));
      const account = claudeAccount(['exit 1']);
      handler(account);
      expect(seen).toEqual([account.id]);
      // The error's name only, never its message.
      expect(String(warn.mock.calls[0]?.[0])).toMatch(/: usage not cleared \(\w+\)$/);
    } finally {
      warn.mockRestore();
    }
  });

  it('makes the next read ask the agent again instead of showing the old windows', async () => {
    let settled = gate<void>();
    const routes = app(claudeCode, { now: clock().now, refreshed: () => settled.resolve() });
    const account = claudeAccount([`printf 'Current session: 20%% used\\n'`]);
    await timedRead(routes, account);
    await settled.promise;
    settled = gate<void>();
    expect((await timedRead(routes, account)).usage.subscription_state).toBe('current');
    loginChanged(new AdapterRegistry([claudeCode]), () => {})(account);
    const { usage } = await timedRead(routes, account);
    expect(usage.subscription).toBeNull();
    expect(usage.subscription_state).toBe('refreshing');
    await settled.promise;
    expect(calls(account)).toBe(2);
  });
});

describe('account usage reads behind the history scan', () => {
  /** An adapter whose history scan and windows the test hands out by hand. */
  function handAdapter(time: ReturnType<typeof clock>) {
    const scans: Array<ReturnType<typeof gate<AgentUsage | null>>> = [];
    const windows = new BackgroundRefresh<
      { key: string; label: string; used_percentage: number; resets: string | null }[]
    >({
      successTtlMs: 60_000,
      failureTtlMs: 300_000,
      maxKeys: 8,
      now: time.now,
    });
    const cleared: number[] = [];
    let probe =
      gate<{ key: string; label: string; used_percentage: number; resets: string | null }[]>();
    const adapter: AgentAdapter = {
      ...claudeCode,
      id: 'hand',
      usageStats: () => {
        const scan = gate<AgentUsage | null>();
        scans.push(scan);
        return scan.promise;
      },
      liveUsage: () => null,
      readSubscriptionUsage: (account, { refresh }): SubscriptionUsageRead => {
        const key = String(account.id);
        const settled = refresh ? windows.refresh(key, () => probe.promise) : null;
        return { reading: windows.read(key), settled: settled ? settled.then(() => {}) : null };
      },
      clearAccountCaches: (account) => {
        cleared.push(account.id);
        windows.clear(String(account.id));
      },
    };
    return {
      adapter,
      scans,
      cleared,
      finishProbe: (value: Parameters<typeof probe.resolve>[0]) => {
        probe.resolve(value);
        probe = gate();
      },
    };
  }

  function handAccount(): Account {
    const label = `hand-${++labels}`;
    const dir = fx.paths.accountConfigDir(fx.ids.profile, 'hand', label);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ cleanupPeriodDays: 4000 }));
    const account = fx.stores.accounts.create({
      profile_id: fx.ids.profile,
      agent_type: 'hand',
      label,
      config_dir: dir,
      skip_permissions_default: false,
    });
    fx.stores.accounts.setLoggedIn(account.id, true);
    return fx.stores.accounts.get(account.id);
  }

  const totals = (input: number): AgentUsage => ({
    input_tokens: input,
    output_tokens: 1,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    message_count: 1,
  });

  it('answers without the scan, then carries its totals with their age', async () => {
    const time = clock();
    const hand = handAdapter(time);
    let refreshed = gate<void>();
    const routes = app(hand.adapter, {
      historyFirstWaitMs: 0,
      now: time.now,
      refreshed: () => refreshed.resolve(),
    });
    const account = handAccount();

    const first = await timedRead(routes, account);
    expect(first.elapsed).toBeLessThan(BUDGET_MS);
    expect(first.usage.agent_usage).toBeNull();
    expect(first.usage.agent_usage_at).toBeNull();
    // Further reads while the scan is out start no second scan.
    await timedRead(routes, account);
    expect(hand.scans).toHaveLength(1);

    hand.scans[0]!.resolve(totals(100));
    await refreshed.promise;
    refreshed = gate<void>();
    const second = await timedRead(routes, account);
    expect(second.usage.agent_usage?.input_tokens).toBe(100);
    expect(second.usage.agent_usage_at).toBe('2026-12-08T10:00:00.000Z');

    // Fresh for thirty seconds: no scan. Then the old totals answer while one runs.
    time.advance(29_999);
    await timedRead(routes, account);
    expect(hand.scans).toHaveLength(1);
    time.advance(1);
    const stale = await timedRead(routes, account);
    expect(stale.elapsed).toBeLessThan(BUDGET_MS);
    expect(stale.usage.agent_usage?.input_tokens).toBe(100);
    expect(stale.usage.agent_usage_at).toBe('2026-12-08T10:00:00.000Z');
    expect(hand.scans).toHaveLength(2);
    // An unchanged result announces nothing.
    let announced = false;
    void refreshed.promise.then(() => (announced = true));
    hand.scans[1]!.resolve(totals(100));
    await vi.waitFor(async () => {
      expect((await timedRead(routes, account)).usage.agent_usage_at).toBe(
        '2026-12-08T10:00:30.000Z',
      );
    });
    expect(announced).toBe(false);
  });

  it('drops results that arrive after the account was deleted, and announces nothing', async () => {
    const time = clock();
    const hand = handAdapter(time);
    const refreshed: number[] = [];
    const routes = app(hand.adapter, {
      historyFirstWaitMs: 0,
      now: time.now,
      refreshed: (a) => refreshed.push(a.id),
    });
    const account = handAccount();
    const { usage } = await timedRead(routes, account);
    expect(usage.subscription_state).toBe('refreshing');
    const removed = await routes.request(`/api/accounts/${account.id}`, { method: 'DELETE' });
    expect(removed.status).toBe(204);
    expect(hand.cleared).toEqual([account.id]);
    hand.scans[0]!.resolve(totals(5));
    hand.finishProbe([{ key: 'session', label: 'session', used_percentage: 1, resets: null }]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(refreshed).toEqual([]);
  });

  it('reports kept windows unavailable once stale when no read can start', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const time = clock();
      const hand = handAdapter(time);
      let floorBroken = false;
      const adapter: AgentAdapter = {
        ...hand.adapter,
        // Stands in for a settings.json the floor cannot be confirmed in.
        applyTranscriptRetention: () => {
          if (floorBroken) throw new Error('settings.json could not be parsed');
        },
      };
      const refreshed: number[] = [];
      const routes = app(adapter, {
        historyFirstWaitMs: 0,
        now: time.now,
        refreshed: (a) => refreshed.push(a.id),
      });
      const account = handAccount();
      await timedRead(routes, account);
      hand.scans[0]!.resolve(null);
      hand.finishProbe([{ key: 'session', label: 'session', used_percentage: 7, resets: null }]);
      await vi.waitFor(() => expect(refreshed).toEqual([account.id]));
      expect((await timedRead(routes, account)).usage.subscription_state).toBe('current');

      floorBroken = true;
      expect((await timedRead(routes, account)).usage.subscription_state).toBe('current');
      time.advance(60_000);
      const { usage } = await timedRead(routes, account);
      // The old windows stay, with their age, but are no longer current.
      expect(usage.subscription_state).toBe('unavailable');
      expect(usage.subscription).toEqual({
        windows: [{ key: 'session', label: 'session', used_percentage: 7, resets: null }],
        captured_at: '2026-12-08T10:00:00.000Z',
      });
    } finally {
      warn.mockRestore();
    }
  });

  it('announces once when the windows arrive, however many reads were waiting', async () => {
    const time = clock();
    const hand = handAdapter(time);
    const refreshed: number[] = [];
    const routes = app(hand.adapter, {
      historyFirstWaitMs: 0,
      now: time.now,
      refreshed: (a) => refreshed.push(a.id),
    });
    const account = handAccount();
    const reads = await Promise.all(Array.from({ length: 5 }, () => timedRead(routes, account)));
    for (const { usage } of reads) expect(usage.subscription_state).toBe('refreshing');
    hand.scans[0]!.resolve(null);
    hand.finishProbe([{ key: 'session', label: 'session', used_percentage: 7, resets: null }]);
    await vi.waitFor(() => expect(refreshed).toEqual([account.id]));
    const { usage } = await timedRead(routes, account);
    expect(usage.subscription).toEqual({
      windows: [{ key: 'session', label: 'session', used_percentage: 7, resets: null }],
      captured_at: '2026-12-08T10:00:00.000Z',
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(refreshed).toEqual([account.id]);
  });
});

describe("an account's first usage read", () => {
  const account: Account = {
    id: 9,
    profile_id: 'p',
    agent_type: 'hand',
    label: 'first',
    config_dir: '/nowhere',
    skip_permissions_default: false,
    logged_in: true,
    created_at: '2026-12-08T09:00:00Z',
  };

  function reads() {
    const time = clock();
    return accountUsageReads({
      accounts: { get: () => account, list: () => [account] },
      profiles: { getSettings: () => profileSettingsSchema.parse({}) },
      paths: { profilesDir: '/nowhere' },
      now: time.now,
    });
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits at most 100 ms for its scan, then answers without it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const scan = gate<AgentUsage | null>();
    const adapter = { ...claudeCode, usageStats: () => scan.promise } as AgentAdapter;
    let answer: { value: AgentUsage | null } | undefined;
    void reads()
      .history(adapter, account)
      .then((result) => (answer = result));
    await vi.advanceTimersByTimeAsync(99);
    expect(answer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toMatchObject({ value: null, at: null });
  });

  it('carries a scan that ends within the wait', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const totals: AgentUsage = {
      input_tokens: 3,
      output_tokens: 1,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      message_count: 1,
    };
    const adapter = { ...claudeCode, usageStats: async () => totals } as AgentAdapter;
    const answer = reads().history(adapter, account);
    await vi.advanceTimersByTimeAsync(0);
    expect((await answer).value).toEqual(totals);
  });
});
