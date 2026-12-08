import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { ConsoleReapResult } from '../../../src/pty/console-reap.js';
import { ptyRootsFile, writePtyRoots } from '../../../src/pty/pty-roots.js';
import {
  CONSOLE_REAP_HOLD_MS,
  RuntimeReconciler,
} from '../../../src/runtime/controller/reconcile.js';
import { runtimeDirectory } from '../../../src/runtime/ownership/storage.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';

/**
 * The daemon reaps a dead Windows owner's consoles before it retires the
 * runtime (stage 2 plan, S2-7), with a stand-in reap and an injected
 * platform, so this runs on every OS. Off Windows nothing is reaped.
 */

const fixtures: Array<{ f: ReturnType<typeof runtimeDatabase>; reconciler: RuntimeReconciler }> =
  [];
afterEach(async () => {
  for (const { f, reconciler } of fixtures.splice(0)) {
    await reconciler.close();
    await f.reconciler.close();
    f.db.close();
  }
});

function setup(platform: NodeJS.Platform) {
  const f = runtimeDatabase('interactive');
  const id = f.binding.runtime_id;
  const retired = join(runtimeDirectory(f.home, id), 'retired.json');
  const calls: Array<{ file: string; retiredAlready: boolean }> = [];
  const boots: Array<string | null> = [];
  let finish: (() => void) | null = null;
  let outcome: ConsoleReapResult['outcome'] = 'reaped';
  const reapConsoles = vi.fn(
    async (file: string, ownerBoot: string | null): Promise<ConsoleReapResult> => {
      calls.push({ file, retiredAlready: existsSync(retired) });
      boots.push(ownerBoot);
      if (hold) await new Promise<void>((resolve) => (finish = resolve));
      return { outcome, ended: 0 };
    },
  );
  let hold = false;
  let clock = 1_000_000;
  const reconciler = new RuntimeReconciler({
    home: f.home,
    db: f.db,
    runtimes: f.runtimes,
    sessions: f.sessions,
    conversations: f.conversations,
    events: f.events,
    platform,
    reapConsoles,
    now: () => clock,
  });
  fixtures.push({ f, reconciler });
  return {
    f,
    id,
    retired,
    calls,
    reapConsoles,
    reconciler,
    rootsFile: ptyRootsFile(runtimeDirectory(f.home, id)),
    boots,
    holdReaps: () => (hold = true),
    finish: () => finish?.(),
    /** What the stand-in reap answers from now on. */
    answer: (next: ConsoleReapResult['outcome']) => (outcome = next),
    advance: (ms: number) => (clock += ms),
  };
}

it('reaps a dead Windows owner’s consoles before retiring its runtime', async () => {
  const s = setup('win32');
  expect(await s.reconciler.retire(s.id)).toBe(true);
  expect(s.calls).toEqual([{ file: s.rootsFile, retiredAlready: false }]);
  expect(existsSync(s.retired)).toBe(true);
});

it('reaps nothing off Windows', async () => {
  for (const platform of ['linux', 'darwin'] as const) {
    const s = setup(platform);
    expect(await s.reconciler.retire(s.id)).toBe(true);
    expect(s.reapConsoles).not.toHaveBeenCalled();
  }
});

it('tells the reap the boot the owner’s launch recorded', async () => {
  const s = setup('win32');
  const launch = join(runtimeDirectory(s.f.home, s.id), 'launch.json');
  const boot = '0f0e0d0c-0b0a-4908-8706-050403020100';
  writeFileSync(
    launch,
    JSON.stringify({ ...JSON.parse(readFileSync(launch, 'utf8')), boot_id: boot }),
  );
  expect(await s.reconciler.retire(s.id)).toBe(true);
  expect(s.boots).toEqual([boot]);
});

it('retires when a failed reap leaves no record behind', async () => {
  const s = setup('win32');
  s.reapConsoles.mockRejectedValueOnce(new Error('helper lost'));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    expect(await s.reconciler.retire(s.id)).toBe(true);
  } finally {
    warn.mockRestore();
  }
  expect(existsSync(s.retired)).toBe(true);
});

it('holds retirement for a bounded time while the reap keeps the record', async () => {
  for (const kept of ['unavailable', 'incomplete', 'rejected'] as const) {
    const s = setup('win32');
    writePtyRoots(s.rootsFile, { pid: 999_999, createdAtMs: 1 }, []);
    if (kept === 'rejected') s.reapConsoles.mockRejectedValue(new Error('helper lost'));
    else s.answer(kept);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // Kept: discovery tries again later, and each try reaps again.
      expect(await s.reconciler.retire(s.id)).toBe(false);
      s.advance(CONSOLE_REAP_HOLD_MS - 1);
      expect(await s.reconciler.retire(s.id)).toBe(false);
      expect(existsSync(s.retired)).toBe(false);
      expect(s.reapConsoles).toHaveBeenCalledTimes(2);
      // Past the bound, the runtime retires and the record stays for another reaper.
      s.advance(1);
      expect(await s.reconciler.retire(s.id)).toBe(true);
      expect(existsSync(s.retired)).toBe(true);
      expect(existsSync(s.rootsFile)).toBe(true);
    } finally {
      warn.mockRestore();
    }
  }
});

it('retires once a later reap succeeds', async () => {
  const s = setup('win32');
  writePtyRoots(s.rootsFile, { pid: 999_999, createdAtMs: 1 }, []);
  s.answer('unavailable');
  expect(await s.reconciler.retire(s.id)).toBe(false);
  s.answer('reaped');
  expect(await s.reconciler.retire(s.id)).toBe(true);
  expect(existsSync(s.retired)).toBe(true);
});

/** An ended binding with a result reservation left for maintenance to retire. */
function ended(s: ReturnType<typeof setup>) {
  s.f.db.prepare("UPDATE runtime_bindings SET state = 'exited' WHERE runtime_id = ?").run(s.id);
  s.f.db.prepare('INSERT INTO runtime_result_usage VALUES (?, 1, 10, 0, 0)').run(s.id);
  s.f.db.prepare('INSERT INTO runtime_result_charges VALUES (?, 1, 10)').run(s.id);
}

it('has maintenance reap a recorded Windows owner once before retiring its results', async () => {
  const s = setup('win32');
  ended(s);
  writePtyRoots(s.rootsFile, { pid: 999_999, createdAtMs: 1 }, []);
  s.holdReaps();
  // The reap starts, and maintenance is asked to come back.
  expect(s.reconciler.retireResultReservations(s.id)).toBe(true);
  expect(s.reconciler.retireResultReservations(s.id)).toBe(true);
  expect(s.reapConsoles).toHaveBeenCalledOnce();
  expect(existsSync(s.retired)).toBe(false);
  s.finish();
  await vi.waitFor(() => expect(s.reconciler.retireResultReservations(s.id)).toBe(false));
  // Asked once: a record the reap left and did not keep (an owner still
  // running, say) does not hold retirement.
  expect(s.reapConsoles).toHaveBeenCalledOnce();
  expect(existsSync(s.retired)).toBe(true);
});

it('has maintenance reap again while a kept record holds retirement, for a bounded time', async () => {
  const s = setup('win32');
  ended(s);
  writePtyRoots(s.rootsFile, { pid: 999_999, createdAtMs: 1 }, []);
  s.answer('unavailable');
  expect(s.reconciler.retireResultReservations(s.id)).toBe(true);
  // Each pass once the kept reap has settled reaps again, and asks to come back.
  await vi.waitFor(() => {
    expect(s.reconciler.retireResultReservations(s.id)).toBe(true);
    expect(s.reapConsoles).toHaveBeenCalledTimes(2);
  });
  expect(existsSync(s.retired)).toBe(false);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    s.advance(CONSOLE_REAP_HOLD_MS);
    await vi.waitFor(() => expect(s.reconciler.retireResultReservations(s.id)).toBe(false));
  } finally {
    warn.mockRestore();
  }
  expect(s.reapConsoles).toHaveBeenCalledTimes(2);
  expect(existsSync(s.retired)).toBe(true);
});

it('retires results at once without a record, and off Windows', async () => {
  for (const platform of ['win32', 'linux'] as const) {
    const s = setup(platform);
    ended(s);
    if (platform === 'linux') writePtyRoots(s.rootsFile, { pid: 999_999, createdAtMs: 1 }, []);
    s.reconciler.retireResultReservations(s.id);
    expect(s.reapConsoles).not.toHaveBeenCalled();
    expect(existsSync(s.retired)).toBe(true);
  }
});
