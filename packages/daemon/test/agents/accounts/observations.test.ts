import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { profileSettingsSchema, type Account, type Session } from '@puddle/shared';
import { LoginAnswers } from '../../../src/agents/accounts/login-answers.js';
import { AccountObservations } from '../../../src/agents/accounts/observations.js';
import type { SharedConfigReport } from '../../../src/agents/adapter.js';
import { AdapterRegistry } from '../../../src/agents/registry.js';
import type { AccountStore } from '../../../src/db/stores/accounts.js';
import { ApiError } from '../../../src/http/errors.js';
import { HostBackgroundTasks } from '../../../src/host/lifecycle/background.js';
import type { PtyManager } from '../../../src/pty/pty-manager.js';
import { fakeAdapter } from '../../helpers/daemon-fixtures.js';

function fixture(
  options: {
    binary?: string;
    noCheck?: boolean;
    reconcile?: (account: Account) => void;
    floor?: (account: Pick<Account, 'config_dir'>, days: number) => void;
    /** Stands in for ProfileSharedConfig.applyAccountLogged. */
    shared?: (account: Account) => Promise<SharedConfigReport | null>;
    /** Stands in for ProfileSharedConfig.collectLaunchSettings. */
    collect?: (account: Account, keep: (sessionId: string) => boolean) => Promise<number>;
    /** Session rows by id, for the launch file collection. */
    sessions?: Record<string, Pick<Session, 'account_id' | 'status'>>;
    /** Place the config dir inside the profiles tree (true) or outside it. */
    owned?: boolean;
    days?: number;
    /** The adapter's check reads the OS credential store (K23 review). */
    keyring?: boolean;
    /** The host the observations decide by; the real one by default. */
    platform?: NodeJS.Platform;
    /** Stands in for HistorySkillInstaller.account (M14a). */
    skill?: (account: Account, options?: { beforeLaunch?: boolean }) => Promise<void>;
  } = {},
) {
  const home = mkdtempSync(join(tmpdir(), 'puddle-observations-'));
  const profilesDir = join(home, 'profiles');
  const configDir = options.owned
    ? join(profilesDir, 'fixture', 'accounts', 'fake', 'fixture')
    : join(home, 'elsewhere');
  mkdirSync(profilesDir, { recursive: true });
  mkdirSync(configDir, { recursive: true });
  const account: Account = {
    id: 1,
    profile_id: 'fixture',
    agent_type: 'fake',
    label: 'fixture',
    config_dir: configDir,
    skip_permissions_default: false,
    logged_in: false,
    created_at: '2026-01-01T00:00:00Z',
  };
  const check = vi.fn(async () => true);
  const adapter = {
    // Any installed executable will do; Windows has no `/bin/sh`.
    ...fakeAdapter({
      binary: options.binary ?? (process.platform === 'win32' ? process.execPath : '/bin/sh'),
    }),
    checkLoggedIn: options.noCheck ? undefined : check,
    ...(options.reconcile ? { reconcileConfigDir: options.reconcile } : {}),
    ...(options.floor ? { applyTranscriptRetention: options.floor } : {}),
    ...(options.keyring ? { loginCheckKeyring: true as const } : {}),
  };
  // As AccountStore.setLoggedIn: whether the stored flag changed.
  const save = vi.fn((_id: number, value: boolean) => {
    const changed = account.logged_in !== value;
    account.logged_in = value;
    return changed;
  });
  const renewed = vi.fn((_account: Account) => {});
  const answers = new LoginAnswers({ now: () => 1_000_000 });
  const accounts = { get: () => account, list: () => [account], setLoggedIn: save };
  const ptys = new EventEmitter();
  const background = new HostBackgroundTasks();
  const observer = new AccountObservations({
    accounts: accounts as unknown as AccountStore,
    adapters: new AdapterRegistry([adapter]),
    profiles: {
      getSettings: () => profileSettingsSchema.parse({ transcriptRetentionDays: options.days }),
    },
    paths: { profilesDir },
    sharedConfig: {
      applyAccountLogged: options.shared ?? (async () => null),
      ...(options.collect ? { collectLaunchSettings: options.collect } : {}),
    },
    sessions: {
      get: (id: string) => {
        const row = options.sessions?.[id];
        if (!row) throw ApiError.notFound('session', id);
        return row as Session;
      },
    },
    ptys: ptys as PtyManager,
    background,
    loginRenewed: renewed,
    loginAnswers: answers,
    ...(options.platform ? { platform: options.platform } : {}),
    ...(options.skill ? { historySkill: { account: options.skill } } : {}),
  });
  return {
    account,
    check,
    save,
    renewed,
    answers,
    background,
    observer,
    exit: (exitCode = 0, stream = 'login-1') =>
      ptys.emit('exit', { stream, term: 'agent', exitCode }),
    close: async () => {
      observer.close();
      await background.close();
    },
  };
}

describe('account authentication observations', () => {
  it('clears the kept login answer on every login terminal exit for that account', async () => {
    const f = fixture();
    const other = { ...f.account, id: 2 };
    try {
      for (const exitCode of [0, 1]) {
        await f.answers.check(f.account, 'launch', async () => true);
        await f.answers.check(other, 'launch', async () => true);
        f.exit(exitCode);
        expect(f.answers.fresh(f.account, ['launch']), `exit ${exitCode}`).toBe(false);
        expect(f.answers.fresh(other, ['launch'])).toBe(true);
      }
      // Other terminals leave it alone.
      await f.answers.check(f.account, 'launch', async () => true);
      f.exit(0, 'agent');
      expect(f.answers.fresh(f.account, ['launch'])).toBe(true);
    } finally {
      await f.close();
    }
  });

  it('reports a login that keeps the account logged in, which no flag change announces', async () => {
    const f = fixture();
    f.account.logged_in = true;
    try {
      f.exit();
      await vi.waitFor(() => expect(f.renewed).toHaveBeenCalledOnce());
      expect(f.renewed.mock.calls[0]?.[0]).toMatchObject({ id: 1, logged_in: true });
      expect(f.save).toHaveBeenCalledWith(1, true);
    } finally {
      await f.close();
    }
  });

  it('leaves a login that changed the flag to the flag change alone', async () => {
    const f = fixture();
    try {
      f.exit();
      await vi.waitFor(() => expect(f.save).toHaveBeenCalledOnce());
      await f.background.close();
      expect(f.account.logged_in).toBe(true);
      expect(f.renewed).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it('checks the sign-in again whatever the exit code, including Windows -1 and a signal', async () => {
    // K21: Claude Code, Codex and Gemini stay in their TUI after signing in,
    // and a Windows console can report -1, so a non-zero exit is no evidence
    // that nothing changed.
    for (const exitCode of [0, 1, -1, 129]) {
      const f = fixture();
      try {
        f.exit(exitCode);
        await f.close();
        expect(f.check, `exit ${exitCode}`).toHaveBeenCalledOnce();
        expect(f.account.logged_in, `exit ${exitCode}`).toBe(true);
      } finally {
        await f.close();
      }
    }
  });

  it('clears a stale flag when the check after a failed exit says signed out', async () => {
    const f = fixture();
    f.account.logged_in = true;
    f.check.mockResolvedValue(false);
    try {
      f.exit(-1);
      await f.close();
      expect(f.account.logged_in).toBe(false);
    } finally {
      await f.close();
    }
  });

  it('reports no renewal for a failed login or a startup check', async () => {
    const f = fixture();
    f.account.logged_in = true;
    try {
      f.exit(1);
      f.observer.refresh();
      await f.background.close();
      expect(f.renewed).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it('drains an admitted login probe and stops accepting exit observations on closure', async () => {
    const f = fixture();
    let release!: (loggedIn: boolean) => void;
    f.check.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    );
    try {
      f.exit();
      await vi.waitFor(() => expect(f.check).toHaveBeenCalledOnce());
      f.observer.close();
      const closed = vi.fn();
      const closing = f.background.close().then(closed);
      f.exit();
      await Promise.resolve();
      expect(closed).not.toHaveBeenCalled();
      release(true);
      await closing;
      expect(f.account.logged_in).toBe(true);
      expect(f.save).toHaveBeenCalledOnce();
      expect(f.check).toHaveBeenCalledOnce();
    } finally {
      release?.(false);
      await f.close();
    }
  });

  it('serialises startup and login checks so an older result cannot overwrite the newer one', async () => {
    const f = fixture();
    let release!: (loggedIn: boolean) => void;
    f.check.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    );
    try {
      f.observer.refresh();
      await vi.waitFor(() => expect(f.check).toHaveBeenCalledOnce());
      f.exit();
      await Promise.resolve();
      expect(f.check).toHaveBeenCalledOnce();
      release(false);
      await f.close();
      expect(f.check).toHaveBeenCalledTimes(2);
      expect(f.save.mock.calls.map(([, value]) => value)).toEqual([false, true]);
      expect(f.account.logged_in).toBe(true);
    } finally {
      release?.(false);
      await f.close();
    }
  });

  it('coalesces repeated exits during a probe into a fresh check after it finishes', async () => {
    const f = fixture();
    let release!: (loggedIn: boolean) => void;
    f.check.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    );
    try {
      f.exit();
      await vi.waitFor(() => expect(f.check).toHaveBeenCalledOnce());
      for (let exit = 0; exit < 10; exit++) f.exit();
      release(false);
      await f.close();
      expect(f.check).toHaveBeenCalledTimes(2);
      expect(f.account.logged_in).toBe(true);
    } finally {
      release?.(false);
      await f.close();
    }
  });

  it('preserves the stored flag for absent binaries and unanswerable login checks', async () => {
    const f = fixture({ binary: '/missing/puddle-fixture-agent' });
    f.account.logged_in = true;
    f.check.mockRejectedValue(new Error('unavailable'));
    try {
      f.observer.refresh();
      const hold = f.background.pause();
      await hold.drain();
      hold.release();
      expect(f.check).not.toHaveBeenCalled();
      f.exit();
      await f.close();
      // K21 review: a login's ending takes the same binary guard as boot.
      expect(f.check).not.toHaveBeenCalled();
      expect(f.save).not.toHaveBeenCalled();
      expect(f.account.logged_in).toBe(true);
    } finally {
      await f.close();
    }
    // With the binary there, a login check that cannot answer leaves the flag too.
    const g = fixture();
    g.account.logged_in = true;
    g.check.mockRejectedValue(new Error('unavailable'));
    try {
      g.exit();
      await g.close();
      expect(g.check).toHaveBeenCalledOnce();
      expect(g.save).not.toHaveBeenCalled();
      expect(g.account.logged_in).toBe(true);
    } finally {
      await g.close();
    }
  });

  /**
   * K23 review, finding 2: a check that asks a CLI reading the OS credential
   * store (Antigravity) may raise a keyring unlock or access prompt on a Linux
   * or macOS desktop. The checks nobody started (the boot sweep and Settings'
   * background re-check) skip such an agent there, leaving the flag as it is.
   * A login the owner runs is still checked, and Windows checks as before.
   */
  it.each(['linux', 'darwin'] as const)(
    'leaves a keyring check out of the unattended checks on %s',
    async (platform) => {
      const f = fixture({ keyring: true, platform });
      f.account.logged_in = true;
      try {
        f.observer.refresh();
        expect(f.observer.verify('fixture')).toBe(0);
        const hold = f.background.pause();
        await hold.drain();
        hold.release();
        expect(f.check).not.toHaveBeenCalled();
        expect(f.save).not.toHaveBeenCalled();
        f.exit();
        await f.close();
        expect(f.check).toHaveBeenCalledOnce();
      } finally {
        await f.close();
      }
    },
  );

  it('still runs the unattended checks for a keyring check on Windows, and for any other check', async () => {
    for (const [keyring, platform] of [
      [true, 'win32'],
      [false, 'linux'],
      [false, 'darwin'],
    ] as const) {
      const f = fixture({ keyring, platform });
      try {
        f.observer.refresh();
        const hold = f.background.pause();
        await hold.drain();
        hold.release();
        expect(f.check, platform).toHaveBeenCalledOnce();
        expect(f.observer.verify('fixture'), platform).toBe(1);
        await f.close();
        expect(f.check, platform).toHaveBeenCalledTimes(2);
      } finally {
        await f.close();
      }
    }
  });

  it('still refreshes the login flag at startup when reconciling the config directory fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = fixture({
      reconcile: () => {
        throw new Error('refusing settings.json: is a symlink Puddle did not create');
      },
    });
    try {
      f.observer.refresh();
      await f.close();
      expect(f.check).toHaveBeenCalledOnce();
      expect(f.account.logged_in).toBe(true);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('account 1'));
    } finally {
      warn.mockRestore();
      await f.close();
    }
  });

  it('applies the profile retention floor at startup after reconcile and before the login check', async () => {
    const order: string[] = [];
    const f = fixture({
      owned: true,
      days: 5000,
      reconcile: () => order.push('reconcile'),
      floor: (_account, days) => order.push(`floor ${days}`),
    });
    f.check.mockImplementation(async () => {
      order.push('check');
      return true;
    });
    try {
      f.observer.refresh();
      await f.close();
      expect(order).toEqual(['reconcile', 'floor 5000', 'check']);
    } finally {
      await f.close();
    }
  });

  it('applies the floor even when the binary is missing, and not on login exits', async () => {
    const floor = vi.fn();
    const f = fixture({ owned: true, floor, binary: '/missing/puddle-fixture-agent' });
    try {
      f.observer.refresh();
      const hold = f.background.pause();
      await hold.drain();
      hold.release();
      expect(floor).toHaveBeenCalledOnce();
      expect(floor).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), 3650);
      f.exit();
      await f.close();
      expect(floor).toHaveBeenCalledOnce();
    } finally {
      await f.close();
    }
  });

  it('still applies the floor and checks the login when reconcile fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const floor = vi.fn();
    const f = fixture({
      owned: true,
      floor,
      reconcile: () => {
        throw new Error('reconcile failed');
      },
    });
    try {
      f.observer.refresh();
      await f.close();
      expect(floor).toHaveBeenCalledOnce();
      expect(f.check).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
      await f.close();
    }
  });

  it('logs a failed floor by account and still checks the login', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = fixture({
      owned: true,
      floor: () => {
        throw new Error('settings.json: not a valid JSON object');
      },
    });
    try {
      f.observer.refresh();
      await f.close();
      expect(f.check).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/account 1: .*retention/));
    } finally {
      warn.mockRestore();
      await f.close();
    }
  });

  it('never applies the floor to a config dir outside the profiles tree', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const floor = vi.fn();
    const f = fixture({ owned: false, floor });
    try {
      f.observer.refresh();
      await f.close();
      expect(floor).not.toHaveBeenCalled();
      expect(f.check).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('outside the Puddle profiles'));
    } finally {
      warn.mockRestore();
      await f.close();
    }
  });

  it('applies shared profile config at startup after the floor and before the login check', async () => {
    const order: string[] = [];
    const f = fixture({
      owned: true,
      reconcile: () => order.push('reconcile'),
      floor: () => order.push('floor'),
      shared: async (account) => {
        order.push(`shared ${account.id}`);
        return null;
      },
    });
    f.check.mockImplementation(async () => {
      order.push('check');
      return true;
    });
    try {
      f.observer.refresh();
      await f.close();
      expect(order).toEqual(['reconcile', 'floor', 'shared 1', 'check']);
    } finally {
      await f.close();
    }
  });

  it('brings the history skill up to date at startup, after shared config, inside the account check', async () => {
    const order: string[] = [];
    let open!: () => void;
    const held = new Promise<void>((resolve) => (open = resolve));
    const skill = vi.fn(async (account: Account, options?: { beforeLaunch?: boolean }) => {
      order.push(`skill ${account.id} ${JSON.stringify(options ?? null)}`);
      await held;
    });
    const f = fixture({
      owned: true,
      shared: async () => {
        order.push('shared');
        return null;
      },
      collect: async () => {
        order.push('collect');
        return 0;
      },
      skill,
    });
    f.check.mockImplementation(async () => {
      order.push('check');
      return true;
    });
    try {
      f.observer.refresh();
      await vi.waitFor(() => expect(skill).toHaveBeenCalledOnce());
      // A login ending waits on the same account check, so it cannot run yet.
      f.exit();
      await new Promise((resolve) => setImmediate(resolve));
      expect(order).toEqual(['shared', 'skill 1 null']);
      open();
      await f.close();
      expect(order.slice(0, 4)).toEqual(['shared', 'skill 1 null', 'collect', 'check']);
      expect(skill).toHaveBeenCalledExactlyOnceWith(f.account);
    } finally {
      open();
      await f.close();
    }
  });

  it('leaves the history skill to startup: a verify check does not run it', async () => {
    const skill = vi.fn(async () => {});
    const f = fixture({ owned: true, skill });
    try {
      expect(f.observer.verify('fixture')).toBe(1);
      await f.close();
      expect(f.check).toHaveBeenCalled();
      expect(skill).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it('applies shared config at startup only, not on login exits', async () => {
    const shared = vi.fn(async () => null);
    const f = fixture({ owned: true, shared, binary: '/missing/puddle-fixture-agent' });
    try {
      f.observer.refresh();
      const hold = f.background.pause();
      await hold.drain();
      hold.release();
      expect(shared).toHaveBeenCalledOnce();
      f.exit();
      await f.close();
      expect(shared).toHaveBeenCalledOnce();
    } finally {
      await f.close();
    }
  });

  it('collects launch files at startup, keeping only sessions that still launch on the account', async () => {
    const order: string[] = [];
    let keep: ((sessionId: string) => boolean) | undefined;
    const f = fixture({
      owned: true,
      shared: async () => {
        order.push('shared');
        return null;
      },
      collect: async (_account, keepSession) => {
        order.push('collect');
        keep = keepSession;
        return 0;
      },
      sessions: {
        running: { account_id: 1, status: 'running' },
        stopped: { account_id: 1, status: 'stopped' },
        archived: { account_id: 1, status: 'archived' },
        migrated: { account_id: 2, status: 'running' },
      },
    });
    f.check.mockImplementation(async () => {
      order.push('check');
      return true;
    });
    try {
      f.observer.refresh();
      await f.close();
      expect(order).toEqual(['shared', 'collect', 'check']);
      expect(keep?.('running')).toBe(true);
      expect(keep?.('stopped')).toBe(true);
      expect(keep?.('archived')).toBe(false);
      expect(keep?.('migrated')).toBe(false);
      expect(keep?.('deleted')).toBe(false);
    } finally {
      await f.close();
    }
  });

  it('still checks the login when collecting launch files throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = fixture({
      owned: true,
      collect: async () => {
        throw new Error('collection broke');
      },
    });
    try {
      f.observer.refresh();
      await f.close();
      expect(f.check).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/account 1: .*launch settings/));
    } finally {
      warn.mockRestore();
      await f.close();
    }
  });

  it('still checks the login when applying shared config throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = fixture({
      owned: true,
      shared: async () => {
        throw new Error('shared config broke');
      },
    });
    try {
      f.observer.refresh();
      await f.close();
      expect(f.check).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/account 1: .*shared config/));
    } finally {
      warn.mockRestore();
      await f.close();
    }
  });

  it('uses successful login exit evidence only for adapters without an authentication check', async () => {
    const f = fixture({ noCheck: true });
    try {
      f.exit(1);
      f.observer.refresh();
      const hold = f.background.pause();
      await hold.drain();
      hold.release();
      expect(f.save).not.toHaveBeenCalled();
      f.exit();
      await f.close();
      expect(f.account.logged_in).toBe(true);
    } finally {
      await f.close();
    }
  });
});
