import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  LOGIN_KEEP_OPEN_MS,
  profileSettingsSchema,
  type Account,
  type LoginState,
} from '@puddle/shared';
import { LOGIN_TIMING, type LoginClock } from '../../../src/agents/accounts/login-watch.js';
import { AccountObservations } from '../../../src/agents/accounts/observations.js';
import type { AgentAdapter, LoginVerdict } from '../../../src/agents/adapter.js';
import { AdapterRegistry } from '../../../src/agents/registry.js';
import type { AccountStore } from '../../../src/db/stores/accounts.js';
import { ApiError } from '../../../src/http/errors.js';
import { HostBackgroundTasks } from '../../../src/host/lifecycle/background.js';
import type { PtyManager } from '../../../src/pty/pty-manager.js';
import { fakeAdapter } from '../../helpers/daemon-fixtures.js';

/**
 * The login watch (K21, fork protocol 83). The clock, the file metadata and the
 * login terminal are fakes: no timer, file or process of the machine is used,
 * and no agent binary runs.
 */
class ManualClock implements LoginClock {
  time = 0;
  private seq = 0;
  private readonly timers = new Map<number, { at: number; fn: () => void }>();
  now = (): number => this.time;
  after = (ms: number, fn: () => void): (() => void) => {
    const id = this.seq++;
    this.timers.set(id, { at: this.time + ms, fn });
    return () => this.timers.delete(id);
  };
  get pending(): number {
    return this.timers.size;
  }
  /** Fires every timer due within `ms`, in order, settling the work each one starts. */
  async advance(ms: number): Promise<void> {
    const end = this.time + ms;
    await settle();
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | undefined;
      for (const entry of this.timers)
        if (entry[1].at <= end && (!next || entry[1].at < next[1].at)) next = entry;
      if (!next) break;
      this.timers.delete(next[0]);
      this.time = Math.max(this.time, next[1].at);
      next[1].fn();
      await settle();
    }
    this.time = end;
  }
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 12; turn++) await new Promise<void>((done) => setImmediate(done));
}

function fixture(
  options: {
    presence?: boolean;
    screen?: (text: string) => LoginVerdict;
    evidence?: boolean;
    loggedIn?: boolean;
    noCheck?: boolean;
    /** An agent binary that resolves nowhere, as after an uninstall. */
    missingBinary?: boolean;
  } = {},
) {
  const home = mkdtempSync(join(tmpdir(), 'puddle-login-watch-'));
  const profilesDir = join(home, 'profiles');
  const configDir = join(profilesDir, 'fixture', 'accounts', 'fake', 'fixture');
  mkdirSync(configDir, { recursive: true });
  const evidencePath = join(configDir, 'evidence');
  const account: Account = {
    id: 1,
    profile_id: 'fixture',
    agent_type: 'fake',
    label: 'fixture',
    config_dir: configDir,
    skip_permissions_default: false,
    logged_in: options.loggedIn ?? false,
    created_at: '2026-01-01T00:00:00Z',
  };
  const rows = new Map<number, Account>([[1, account]]);
  /** What the agent's own check answers. */
  const agent = { signedIn: false };
  const check = vi.fn(async (_account: Account) => agent.signedIn);
  const adapter: AgentAdapter = {
    ...fakeAdapter({
      binary: options.missingBinary
        ? 'puddle-k21-agent-that-is-not-installed'
        : process.platform === 'win32'
          ? process.execPath
          : '/bin/sh',
    }),
    checkLoggedIn: options.noCheck ? undefined : check,
    ...(options.evidence === false ? {} : { loginEvidence: () => [evidencePath] }),
    ...(options.presence ? { loginCheck: 'presence' as const } : {}),
    ...(options.screen ? { loginScreen: options.screen } : {}),
  };
  const save = vi.fn((id: number, value: boolean) => {
    const row = rows.get(id);
    if (!row) return false;
    const changed = row.logged_in !== value;
    row.logged_in = value;
    return changed;
  });
  const accounts = {
    get: (id: number) => {
      const row = rows.get(id);
      if (!row) throw ApiError.notFound('account', String(id));
      return row;
    },
    list: () => [...rows.values()],
    setLoggedIn: save,
  };
  // File metadata stand-ins: a path's value changes when the agent writes it.
  const files = new Map<string, string>();
  const fingerprint = vi.fn(async (paths: readonly string[]) =>
    paths.map((path) => files.get(path) ?? '-').join('|'),
  );
  const live = new Set<string>();
  const terminal = { text: '' };
  const kills: Array<[string, string | undefined]> = [];
  const ptys = Object.assign(new EventEmitter(), {
    has: (stream: string, term: string) => term === 'agent' && live.has(stream),
    kill: vi.fn((stream: string, _term: string, signal?: string) => {
      kills.push([stream, signal]);
      return live.has(stream);
    }),
    statusOutput: vi.fn(async () => terminal.text),
  });
  const viewers = new Map<string, number>();
  const states: Array<[number, LoginState]> = [];
  const renewed = vi.fn();
  const clock = new ManualClock();
  const background = new HostBackgroundTasks();
  const observer = new AccountObservations({
    accounts: accounts as unknown as AccountStore,
    adapters: new AdapterRegistry([adapter]),
    profiles: { getSettings: () => profileSettingsSchema.parse({}) },
    paths: { profilesDir },
    sharedConfig: { applyAccountLogged: async () => null },
    ptys: ptys as unknown as PtyManager,
    background,
    clock,
    fingerprint,
    loginViewers: (stream) => viewers.get(stream) ?? 0,
    loginState: (row, state) => states.push([row.id, state]),
    loginRenewed: renewed,
  });
  const stream = 'login-1';
  return {
    account,
    rows,
    agent,
    adapter,
    check,
    save,
    files,
    fingerprint,
    terminal,
    ptys,
    kills,
    viewers,
    states,
    renewed,
    clock,
    background,
    observer,
    stream,
    /** The login route: spawn (or reattach) and tell the watch, with the dialog attached. */
    open: () => {
      live.add(stream);
      viewers.set(stream, 1);
      observer.opened(accounts.get(1));
    },
    /** The dialog closed: its terminal view detached. */
    detach: () => viewers.set(stream, 0),
    output: () => ptys.emit('data', { stream, term: 'agent', data: 'x' }),
    /** The agent finished the sign-in: its files changed and its check says yes. */
    signIn: () => {
      files.set(evidencePath, 'written');
      agent.signedIn = true;
    },
    exit: (exitCode: number) => {
      live.delete(stream);
      viewers.delete(stream);
      ptys.emit('exit', { stream, term: 'agent', exitCode });
    },
    close: async () => {
      observer.close();
      await background.close();
    },
  };
}

type Fixture = ReturnType<typeof fixture>;

async function run(f: Fixture, body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } finally {
    await f.close();
  }
}

describe('login watch', () => {
  it('does nothing at all while no login runs', async () => {
    const f = fixture();
    await run(f, async () => {
      expect(f.ptys.listenerCount('data')).toBe(0);
      await f.clock.advance(10 * 60_000);
      expect(f.clock.pending).toBe(0);
      expect(f.fingerprint).not.toHaveBeenCalled();
      // And again once a login has come and gone.
      f.open();
      await f.clock.advance(0);
      expect(f.ptys.listenerCount('data')).toBe(1);
      f.exit(0);
      await f.clock.advance(0);
      expect(f.ptys.listenerCount('data')).toBe(0);
      expect(f.clock.pending).toBe(0);
      const calls = f.fingerprint.mock.calls.length;
      await f.clock.advance(10 * 60_000);
      expect(f.fingerprint.mock.calls.length).toBe(calls);
    });
  });

  it('notices a sign-in while the login terminal stays open, then stops the agent', async () => {
    const f = fixture();
    await run(f, async () => {
      f.open();
      await f.clock.advance(0);
      // Priming reads the metadata as it was: no check yet.
      expect(f.fingerprint).toHaveBeenCalledOnce();
      expect(f.check).not.toHaveBeenCalled();
      await f.clock.advance(LOGIN_TIMING.firstPollMs);
      expect(f.check).not.toHaveBeenCalled();
      f.signIn();
      f.output();
      await f.clock.advance(LOGIN_TIMING.outputDelayMs);
      expect(f.check).toHaveBeenCalledOnce();
      expect(f.account.logged_in).toBe(true);
      expect(f.states).toEqual([[1, 'signed_in']]);
      // The dialog has time to say so, then the agent is asked to end, then forced.
      expect(f.kills).toEqual([]);
      await f.clock.advance(LOGIN_TIMING.quietMs);
      expect(f.kills).toEqual([[f.stream, undefined]]);
      await f.clock.advance(LOGIN_TIMING.stopGraceMs);
      expect(f.kills).toEqual([
        [f.stream, undefined],
        [f.stream, 'SIGKILL'],
      ]);
      // Its exit needs no second check, and leaves nothing behind.
      f.exit(-1);
      await f.clock.advance(0);
      expect(f.check).toHaveBeenCalledOnce();
      expect(f.states).toEqual([[1, 'signed_in']]);
      expect(f.clock.pending).toBe(0);
      expect(f.ptys.listenerCount('data')).toBe(0);
    });
  });

  it('stops asking for the forced kill once the agent ended by itself', async () => {
    const f = fixture();
    await run(f, async () => {
      f.open();
      await f.clock.advance(0);
      f.signIn();
      await f.clock.advance(LOGIN_TIMING.firstPollMs);
      expect(f.account.logged_in).toBe(true);
      await f.clock.advance(LOGIN_TIMING.quietMs);
      f.exit(0);
      await f.clock.advance(LOGIN_TIMING.stopGraceMs * 2);
      expect(f.kills).toEqual([[f.stream, undefined]]);
    });
  });

  // K21 review: the agent may still be writing after the first positive check
  // (Claude Code's `.claude.json`, which also holds its onboarding seed).
  it('waits for the login to go quiet before it hangs up the agent', async () => {
    const f = fixture();
    await run(f, async () => {
      f.open();
      await f.clock.advance(0);
      f.signIn();
      f.output();
      await f.clock.advance(LOGIN_TIMING.outputDelayMs);
      expect(f.account.logged_in).toBe(true);
      // The agent keeps drawing for 20 s after the check: nothing is ended.
      for (let tick = 0; tick < 10; tick++) {
        f.output();
        await f.clock.advance(2_000);
      }
      expect(f.kills).toEqual([]);
      // Quiet for long enough: then the hang-up.
      await f.clock.advance(LOGIN_TIMING.quietMs);
      expect(f.kills).toEqual([[f.stream, undefined]]);
    });
  });

  it('keeps the agent running while the files it declared still change after the check', async () => {
    const f = fixture();
    await run(f, async () => {
      f.open();
      await f.clock.advance(0);
      f.signIn();
      await f.clock.advance(LOGIN_TIMING.firstPollMs);
      expect(f.account.logged_in).toBe(true);
      // Its files are written again every 3 s, with no output.
      for (let tick = 0; tick < 4; tick++) {
        f.files.set(join(f.account.config_dir, 'evidence'), `later ${tick}`);
        await f.clock.advance(3_000);
      }
      expect(f.kills).toEqual([]);
      await f.clock.advance(LOGIN_TIMING.quietMs);
      expect(f.kills).toEqual([[f.stream, undefined]]);
    });
  });

  it('hangs up at the cap however busy the login stays', async () => {
    const f = fixture();
    await run(f, async () => {
      f.open();
      await f.clock.advance(0);
      f.signIn();
      await f.clock.advance(LOGIN_TIMING.firstPollMs);
      expect(f.account.logged_in).toBe(true);
      for (let tick = 0; tick < LOGIN_TIMING.finishCapMs / 1_000 - 1; tick++) {
        f.output();
        await f.clock.advance(1_000);
      }
      expect(f.kills).toEqual([]);
      for (let tick = 0; tick < 3; tick++) {
        f.output();
        await f.clock.advance(1_000);
      }
      expect(f.kills).toEqual([[f.stream, undefined]]);
    });
  });

  it('backs off its fallback from 2 s to 15 s and checks only after the evidence changed', async () => {
    const f = fixture();
    await run(f, async () => {
      f.open();
      await f.clock.advance(60_000);
      // The prime at 0, then 2, 3, 4.5, 6.75, 10.125 and 15 s apart: 8 reads in a minute.
      expect(f.fingerprint).toHaveBeenCalledTimes(8);
      expect(f.check).not.toHaveBeenCalled();
      // Output that changes nothing costs one metadata read a second at most.
      const reads = f.fingerprint.mock.calls.length;
      for (let tick = 0; tick < 10; tick++) {
        f.output();
        await f.clock.advance(500);
      }
      expect(f.fingerprint.mock.calls.length - reads).toBeLessThanOrEqual(6);
      expect(f.check).not.toHaveBeenCalled();
    });
  });

  it('runs the agent check at most every few seconds however often the evidence changes', async () => {
    const f = fixture();
    await run(f, async () => {
      f.open();
      await f.clock.advance(0);
      for (let tick = 0; tick < 20; tick++) {
        f.files.set(join(f.account.config_dir, 'evidence'), `write ${tick}`);
        f.output();
        await f.clock.advance(LOGIN_TIMING.outputDelayMs);
      }
      // 20 s of changes: one check at most every checkIntervalMs.
      expect(f.check.mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(f.check.mock.calls.length).toBeLessThanOrEqual(
        Math.ceil(20_000 / LOGIN_TIMING.checkIntervalMs) + 1,
      );
      expect(f.account.logged_in).toBe(false);
    });
  });

  it('closing the dialog before the sign-in keeps the agent watched, and a late sign-in still lands', async () => {
    const f = fixture();
    await run(f, async () => {
      f.open();
      await f.clock.advance(0);
      f.detach();
      expect(await f.observer.closeLogin(1)).toEqual({
        logged_in: false,
        login_state: null,
        running: true,
      });
      expect(f.check).toHaveBeenCalledOnce();
      // The browser step finishes a minute after the window closed.
      await f.clock.advance(60_000);
      f.signIn();
      await f.clock.advance(LOGIN_TIMING.maxPollMs);
      expect(f.account.logged_in).toBe(true);
      expect(f.states).toEqual([[1, 'signed_in']]);
      await f.clock.advance(LOGIN_TIMING.quietMs);
      expect(f.kills).toEqual([[f.stream, undefined]]);
    });
  });

  it('stops an unwatched login that never signed in after the keep-open time, and checks once more', async () => {
    const f = fixture();
    await run(f, async () => {
      f.open();
      await f.clock.advance(0);
      f.detach();
      await f.observer.closeLogin(1);
      await f.clock.advance(LOGIN_KEEP_OPEN_MS - LOGIN_TIMING.maxPollMs);
      expect(f.kills).toEqual([]);
      await f.clock.advance(2 * LOGIN_TIMING.maxPollMs);
      expect(f.kills).toEqual([[f.stream, undefined]]);
      await f.clock.advance(LOGIN_TIMING.stopGraceMs);
      expect(f.kills).toEqual([
        [f.stream, undefined],
        [f.stream, 'SIGKILL'],
      ]);
      const checks = f.check.mock.calls.length;
      f.exit(-1);
      await f.clock.advance(0);
      expect(f.check.mock.calls.length).toBe(checks + 1);
      expect(f.clock.pending).toBe(0);
    });
  });

  // K21 review: node-pty reports a signal death as exit 0 on Linux and macOS,
  // so the exit after the daemon's own abandon kill says nothing of a sign-in.
  it('an abandoned login that reports exit 0 neither renews the account nor signs it in', async () => {
    const renew = fixture({ loggedIn: true });
    await run(renew, async () => {
      renew.agent.signedIn = true; // the old sign-in still answers yes
      renew.open();
      await renew.clock.advance(0);
      renew.detach();
      await renew.observer.closeLogin(1);
      await renew.clock.advance(LOGIN_KEEP_OPEN_MS + 2 * LOGIN_TIMING.maxPollMs);
      expect(renew.kills[0]).toEqual([renew.stream, undefined]);
      renew.exit(0);
      await renew.clock.advance(0);
      expect(renew.renewed).not.toHaveBeenCalled();
      expect(renew.account.logged_in).toBe(true);
    });
    const unchecked = fixture({ noCheck: true });
    await run(unchecked, async () => {
      unchecked.open();
      await unchecked.clock.advance(0);
      unchecked.detach();
      await unchecked.observer.closeLogin(1);
      await unchecked.clock.advance(LOGIN_KEEP_OPEN_MS + 2 * LOGIN_TIMING.maxPollMs);
      expect(unchecked.kills[0]).toEqual([unchecked.stream, undefined]);
      unchecked.exit(0);
      await unchecked.clock.advance(0);
      expect(unchecked.save).not.toHaveBeenCalledWith(1, true);
      expect(unchecked.account.logged_in).toBe(false);
      expect(unchecked.states).toEqual([]);
    });
  });

  // K21 review: an absent CLI is not an expired credential (agents/binary.ts).
  it('leaves the flag alone when the agent binary is gone at the ending', async () => {
    const f = fixture({ loggedIn: true, missingBinary: true });
    await run(f, async () => {
      f.open();
      await f.clock.advance(0);
      f.exit(1);
      await f.clock.advance(0);
      expect(f.check).not.toHaveBeenCalled();
      expect(f.account.logged_in).toBe(true);
    });
  });

  it('keeps a login with its dialog open running however long it takes', async () => {
    const f = fixture();
    await run(f, async () => {
      f.open();
      await f.clock.advance(LOGIN_KEEP_OPEN_MS * 3);
      expect(f.kills).toEqual([]);
    });
  });

  it('closing the dialog after the sign-in confirms it at once and stops the agent', async () => {
    const f = fixture();
    await run(f, async () => {
      f.open();
      await f.clock.advance(0);
      f.signIn();
      f.detach();
      expect(await f.observer.closeLogin(1)).toEqual({
        logged_in: true,
        login_state: 'signed_in',
        running: false,
      });
      expect(f.states).toEqual([[1, 'signed_in']]);
      await f.clock.advance(LOGIN_TIMING.quietMs);
      expect(f.kills).toEqual([[f.stream, undefined]]);
      // Closing again while it ends asks nothing more.
      expect(await f.observer.closeLogin(1)).toEqual({
        logged_in: true,
        login_state: 'signed_in',
        running: false,
      });
      expect(f.check).toHaveBeenCalledOnce();
    });
  });

  // K21 review: an adapter with no evidence and no screen verdict (Gemini CLI
  // until K22) answers from files the agent writes before its browser step.
  it('never ends the agent on a closed dialog whose positive answer has no evidence behind it', async () => {
    const f = fixture({ evidence: false });
    await run(f, async () => {
      f.open();
      await f.clock.advance(0);
      // The agent wrote its files early: its check says yes, the browser step still runs.
      f.agent.signedIn = true;
      f.detach();
      const reply = await f.observer.closeLogin(1);
      expect(reply.running).toBe(true);
      await f.clock.advance(60_000);
      expect(f.kills).toEqual([]);
      // It is still ended once nobody has watched it for the keep-open time.
      await f.clock.advance(LOGIN_KEEP_OPEN_MS + LOGIN_TIMING.maxPollMs);
      expect(f.kills[0]).toEqual([f.stream, undefined]);
    });
  });

  it('never ends the agent on a reopened login whose positive answer has no evidence behind it', async () => {
    const f = fixture({ evidence: false });
    await run(f, async () => {
      f.open();
      await f.clock.advance(0);
      f.agent.signedIn = true;
      f.open();
      await f.clock.advance(0);
      expect(f.check).toHaveBeenCalledOnce();
      await f.clock.advance(60_000);
      expect(f.kills).toEqual([]);
    });
  });

  // K23: an agent whose sign-in leaves no file Puddle may look at and no screen
  // Puddle can read (Antigravity keeps it in the system's credential store)
  // has only its status command. Login output wakes that check, at most once
  // per interval, and a positive answer is recorded but ends nothing.
  it('asks a blind login after its output, rate-limited, and never ends the agent on the answer', async () => {
    const f = fixture({ evidence: false });
    await run(f, async () => {
      f.open();
      await f.clock.advance(0);
      // Without output nothing has changed: the fallback never asks.
      await f.clock.advance(60_000);
      expect(f.check).not.toHaveBeenCalled();
      f.output();
      await f.clock.advance(LOGIN_TIMING.outputDelayMs);
      expect(f.check).toHaveBeenCalledOnce();
      expect(f.account.logged_in).toBe(false);
      // More output at once waits for the interval: one more check, not one per burst.
      for (let tick = 0; tick < 4; tick++) {
        f.output();
        await f.clock.advance(LOGIN_TIMING.outputDelayMs);
      }
      expect(f.check).toHaveBeenCalledOnce();
      await f.clock.advance(LOGIN_TIMING.checkIntervalMs);
      expect(f.check).toHaveBeenCalledTimes(2);
      // Quiet again: no further checks.
      await f.clock.advance(60_000);
      expect(f.check).toHaveBeenCalledTimes(2);
      // The sign-in finished: the next output's check records it.
      f.agent.signedIn = true;
      f.output();
      await f.clock.advance(LOGIN_TIMING.outputDelayMs);
      expect(f.check).toHaveBeenCalledTimes(3);
      expect(f.account.logged_in).toBe(true);
      expect(f.states).toEqual([[1, 'signed_in']]);
      // No evidence stands behind it, so the agent is left to end by itself.
      await f.clock.advance(60_000);
      expect(f.kills).toEqual([]);
      expect(f.check).toHaveBeenCalledTimes(3);
    });
  });

  it('answers a close with no login running from the stored flag, without a check', async () => {
    const f = fixture({ loggedIn: true });
    await run(f, async () => {
      expect(await f.observer.closeLogin(1)).toEqual({
        logged_in: true,
        login_state: null,
        running: false,
      });
      expect(f.check).not.toHaveBeenCalled();
    });
  });

  it('opening the login again checks at once and resets the backoff', async () => {
    const f = fixture();
    await run(f, async () => {
      f.open();
      await f.clock.advance(60_000);
      expect(f.check).not.toHaveBeenCalled();
      f.signIn();
      f.open();
      await f.clock.advance(0);
      expect(f.check).toHaveBeenCalledOnce();
      expect(f.account.logged_in).toBe(true);
      expect(f.ptys.listenerCount('data')).toBe(1);
    });
  });

  it('leaves a re-login of a signed-in account to the user, with no live check', async () => {
    const f = fixture({ loggedIn: true });
    await run(f, async () => {
      f.open();
      await f.clock.advance(0);
      f.signIn();
      f.output();
      await f.clock.advance(60_000);
      expect(f.check).not.toHaveBeenCalled();
      expect(f.kills).toEqual([]);
      // Its exit checks, and new credentials count as a renewed login.
      f.exit(-1);
      await f.clock.advance(0);
      expect(f.check).toHaveBeenCalledOnce();
      expect(f.renewed).toHaveBeenCalledOnce();
      expect(f.states).toEqual([[1, 'signed_in']]);
    });
  });

  it('an account deleted mid-login leaves no watch, no timer and no write', async () => {
    const f = fixture();
    await run(f, async () => {
      f.open();
      await f.clock.advance(0);
      // The delete route: forget the watch, then kill the PTY.
      f.observer.forget(1);
      f.rows.delete(1);
      expect(f.clock.pending).toBe(0);
      expect(f.ptys.listenerCount('data')).toBe(0);
      f.signIn();
      await f.clock.advance(60_000);
      f.exit(-1);
      await f.clock.advance(0);
      expect(f.check).not.toHaveBeenCalled();
      expect(f.save).not.toHaveBeenCalled();
      expect(f.states).toEqual([]);
    });
  });

  it('drops a watch whose account id now names another account', async () => {
    const f = fixture();
    await run(f, async () => {
      f.open();
      await f.clock.advance(0);
      // Deleted without the route (a stale id), and a new account took the id.
      f.rows.set(1, { ...f.account, created_at: '2026-02-02T00:00:00Z' });
      f.signIn();
      await f.clock.advance(LOGIN_TIMING.firstPollMs);
      expect(f.check).not.toHaveBeenCalled();
      expect(f.kills).toEqual([]);
      expect(f.clock.pending).toBe(0);
      expect(f.ptys.listenerCount('data')).toBe(0);
    });
  });

  it('two logins of one account: the first one stop timers never reach the second', async () => {
    const f = fixture();
    await run(f, async () => {
      f.open();
      f.open(); // a second window reattaches to the same PTY
      await f.clock.advance(0);
      expect(f.ptys.listenerCount('data')).toBe(1);
      f.signIn();
      await f.clock.advance(LOGIN_TIMING.checkIntervalMs);
      expect(f.account.logged_in).toBe(true);
      // The user typed /exit before the stop came, then opened Login again.
      f.exit(0);
      f.open();
      await f.clock.advance(LOGIN_TIMING.quietMs + LOGIN_TIMING.stopGraceMs);
      expect(f.kills).toEqual([]);
      expect(f.ptys.listenerCount('data')).toBe(1);
    });
  });

  it('ignores a login opened for a PTY that already ended', async () => {
    const f = fixture();
    await run(f, async () => {
      f.observer.opened(f.account);
      await f.clock.advance(60_000);
      expect(f.fingerprint).not.toHaveBeenCalled();
      expect(f.clock.pending).toBe(0);
    });
  });

  it('stops every timer and listener on closure', async () => {
    const f = fixture();
    await run(f, async () => {
      f.open();
      await f.clock.advance(0);
      f.signIn();
      await f.clock.advance(LOGIN_TIMING.firstPollMs);
      f.observer.close();
      expect(f.clock.pending).toBe(0);
      expect(f.ptys.listenerCount('data')).toBe(0);
      expect(f.ptys.listenerCount('exit')).toBe(0);
    });
  });
});

describe('presence-only login checks', () => {
  const screen = (text: string): LoginVerdict =>
    text.includes('READY') ? 'signed_in' : text.includes('REFUSED') ? 'refused' : 'pending';

  it('never reports a sign-in from files written early, and reports the refusal', async () => {
    const f = fixture({ presence: true, screen });
    await run(f, async () => {
      f.open();
      await f.clock.advance(0);
      // The agent writes its credential files before the browser step.
      f.signIn();
      f.output();
      await f.clock.advance(LOGIN_TIMING.outputDelayMs);
      expect(f.account.logged_in).toBe(false);
      expect(f.save).not.toHaveBeenCalledWith(1, true);
      expect(f.states).toEqual([]);
      // Then the provider refuses the client.
      f.terminal.text = 'Error: REFUSED by the provider';
      f.output();
      await f.clock.advance(LOGIN_TIMING.checkIntervalMs);
      expect(f.account.logged_in).toBe(false);
      expect(f.states).toEqual([[1, 'refused']]);
      expect(f.kills).toEqual([]);
      // The exit after it does not turn the files into a sign-in either.
      f.exit(0);
      await f.clock.advance(0);
      expect(f.account.logged_in).toBe(false);
      expect(f.save).not.toHaveBeenCalledWith(1, true);
    });
  });

  it('reports the sign-in once the screen shows the agent ready', async () => {
    const f = fixture({ presence: true, screen });
    await run(f, async () => {
      f.open();
      await f.clock.advance(0);
      f.signIn();
      f.terminal.text = 'READY >';
      f.output();
      await f.clock.advance(LOGIN_TIMING.outputDelayMs);
      expect(f.account.logged_in).toBe(true);
      expect(f.states).toEqual([[1, 'signed_in']]);
    });
  });

  it('may clear the flag at boot but never sets it', async () => {
    const set = fixture({ presence: true, screen });
    await run(set, async () => {
      set.agent.signedIn = true;
      set.observer.refresh();
      await set.background.close();
      expect(set.check).toHaveBeenCalledOnce();
      expect(set.account.logged_in).toBe(false);
      expect(set.save).not.toHaveBeenCalled();
    });
    const clear = fixture({ presence: true, screen, loggedIn: true });
    await run(clear, async () => {
      clear.observer.refresh();
      await clear.background.close();
      expect(clear.account.logged_in).toBe(false);
    });
  });

  it('never reports a sign-in from a closed dialog without the screen verdict', async () => {
    const f = fixture({ presence: true, screen });
    await run(f, async () => {
      f.open();
      await f.clock.advance(0);
      f.signIn();
      expect(await f.observer.closeLogin(1)).toEqual({
        logged_in: false,
        login_state: null,
        running: true,
      });
    });
  });
});

describe('Settings re-check', () => {
  it('checks each shown account in the background at most once a minute', async () => {
    const f = fixture({ loggedIn: true });
    await run(f, async () => {
      f.rows.set(2, { ...f.account, id: 2, label: 'second', logged_in: false });
      expect(f.observer.verify('fixture')).toBe(2);
      await f.clock.advance(0);
      await vi.waitFor(() => expect(f.check).toHaveBeenCalledTimes(2));
      // A stale flag is corrected from the check.
      await vi.waitFor(() => expect(f.account.logged_in).toBe(false));
      expect(f.observer.verify('fixture')).toBe(0);
      await f.clock.advance(59_000);
      expect(f.observer.verify('fixture')).toBe(0);
      await f.clock.advance(1_000);
      expect(f.observer.verify('fixture')).toBe(2);
      await vi.waitFor(() => expect(f.check).toHaveBeenCalledTimes(4));
      expect(f.states).toEqual([]);
      expect(f.renewed).not.toHaveBeenCalled();
    });
  });

  it('leaves an account with a running login to its watch, and agents without a check alone', async () => {
    const watched = fixture();
    await run(watched, async () => {
      watched.open();
      await watched.clock.advance(0);
      expect(watched.observer.verify('fixture')).toBe(0);
    });
    const unchecked = fixture({ noCheck: true });
    await run(unchecked, async () => {
      expect(unchecked.observer.verify('fixture')).toBe(0);
    });
  });

  it('never sets a presence-only flag from a re-check', async () => {
    const f = fixture({ presence: true });
    await run(f, async () => {
      f.agent.signedIn = true;
      expect(f.observer.verify('fixture')).toBe(1);
      await f.background.close();
      expect(f.check).toHaveBeenCalledOnce();
      expect(f.account.logged_in).toBe(false);
    });
  });
});
