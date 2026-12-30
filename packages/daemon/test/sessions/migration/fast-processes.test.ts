import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeState, Session } from '@puddle/shared';
import type { WindowsProcess } from '@puddle/shared/node/platform';
import type { RuntimeBinding } from '../../../src/db/stores/runtimes.js';
import { ConptyHelper } from '../../../src/pty/conpty-jobs.js';
import {
  parseFastProcessTable,
  type FastProcessSource,
} from '../../../src/sessions/migration/fast-processes.js';
import { computeMigrationPreflight } from '../../../src/sessions/migration/preflight.js';
import {
  readWindowsProcessTable,
  WINDOWS_FAST_READ_TIMEOUT_MS,
} from '../../../src/sessions/migration/windows-processes.js';

/**
 * The fast process table of the migration preflight on Windows: the rows the
 * daemon's helper reads through the Windows API, checked before they are
 * trusted, and the WMI query read instead on any doubt. Runs on every OS
 * through the code's seams. The live comparison of both sources is
 * fast-processes-windows.test.ts.
 */

const NOW = Date.parse('2026-12-29T12:00:00.000Z');
/** A process known to run throughout, as the daemon is: every whole table has it. */
const SELF = 4321;

interface RawRow {
  p: number;
  q: number;
  n: string;
  t: number | null;
  c: string | null;
  e: string | null;
  u?: 1;
}

/** The rows a check sees: a terminal root, its children, the daemon and the system. */
const RAW: RawRow[] = [
  { p: 0, q: 0, n: 'System Idle Process', t: null, c: null, e: null },
  { p: 4, q: 0, n: 'System', t: null, c: null, e: null },
  {
    p: SELF,
    q: 1,
    n: 'node.exe',
    t: NOW - 600_000,
    c: '"C:\\Program Files\\nodejs\\node.exe" daemon.js',
    e: 'C:\\Program Files\\nodejs\\node.exe',
  },
  {
    p: 100,
    q: SELF,
    n: 'node.exe',
    t: NOW - 60_000,
    c: '"C:\\Program Files\\nodejs\\node.exe" fake-agent.js',
    e: 'C:\\Program Files\\nodejs\\node.exe',
  },
  {
    p: 101,
    q: 100,
    n: 'cmd.exe',
    t: NOW - 30_000,
    c: 'C:\\WINDOWS\\system32\\cmd.exe /d /s /c "npm run dev"',
    e: 'C:\\WINDOWS\\system32\\cmd.exe',
  },
  {
    p: 102,
    q: 101,
    n: 'node.exe',
    t: NOW - 20_000,
    c: 'node C:\\work\\café\\漢字\\run.js --label "naïve 🙂" line\\n',
    e: 'C:\\Program Files\\nodejs\\node.exe',
  },
  // Withheld by Windows: an elevated child, listed with no command line.
  { p: 103, q: 100, n: 'Elevated.exe', t: NOW - 15_000, c: null, e: null },
  { p: 999, q: SELF, n: 'unrelated.exe', t: NOW - 900_000, c: 'unrelated.exe', e: null },
];

function entry(row: RawRow): WindowsProcess {
  return {
    pid: row.p,
    ppid: row.q,
    name: row.n,
    command: row.n.replace(/\.exe$/i, '').toLowerCase(),
    commandLine: row.c,
    createdAtMs: row.t,
    executablePath: row.e,
  };
}

/** What the WMI query of the shared worker returns for the same processes. */
const WMI: WindowsProcess[] = RAW.map(entry);

const fastSource =
  (json: string): FastProcessSource =>
  async () =>
    parseFastProcessTable(json, SELF);

afterEach(() => {
  vi.useRealTimers();
});

describe('parseFastProcessTable', () => {
  it('builds the rows the WMI table builds for the same processes', () => {
    const table = parseFastProcessTable(JSON.stringify(RAW), SELF);
    expect(table).not.toBeNull();
    expect(table!.unread).toBe(0);
    expect(table!.processes).toEqual(WMI);
    // An empty path reads as none, as in the WMI table.
    const empty = parseFastProcessTable(JSON.stringify([{ ...RAW[2], e: '' }]), SELF)!
      .processes[0]!;
    expect(empty.executablePath).toBeNull();
  });

  it('counts the rows the helper could not read, and keeps them', () => {
    const raw = RAW.map((row) =>
      row.p === 102 ? { ...row, c: null, e: null, u: 1 as const } : row,
    );
    const table = parseFastProcessTable(JSON.stringify(raw), SELF);
    expect(table!.unread).toBe(1);
    expect(table!.processes.map((row) => row.pid)).toEqual(RAW.map((row) => row.p));
  });

  it.each<[string, string]>([
    ['not JSON', '[{"p":1'],
    ['not an array', JSON.stringify({ error: 'snapshot' })],
    ['an empty table', '[]'],
    ['a table without the daemon', JSON.stringify(RAW.filter((row) => row.p !== SELF))],
    ['a row that is not an object', JSON.stringify([...RAW, 7])],
    ['a row that is an array', JSON.stringify([...RAW, [1, 2]])],
    ['a negative pid', JSON.stringify([...RAW, { ...RAW[7], p: -1 }])],
    ['a fractional parent', JSON.stringify([...RAW, { ...RAW[7], p: 5000, q: 1.5 }])],
    ['a missing name', JSON.stringify([...RAW, { ...RAW[7], p: 5000, n: undefined }])],
    ['a creation time as text', JSON.stringify([...RAW, { ...RAW[7], p: 5000, t: '1700' }])],
    ['a missing creation time', JSON.stringify([...RAW, { ...RAW[7], p: 5000, t: undefined }])],
    ['a command line as a number', JSON.stringify([...RAW, { ...RAW[7], p: 5000, c: 7 }])],
    ['a missing path', JSON.stringify([...RAW, { ...RAW[7], p: 5000, e: undefined }])],
    ['an unread mark other than 1', JSON.stringify([...RAW, { ...RAW[7], p: 5000, u: true }])],
    ['the same pid twice', JSON.stringify([...RAW, { ...RAW[7], c: 'other' }])],
  ])('trusts no table for %s', (_name, json) => {
    expect(parseFastProcessTable(json, SELF)).toBeNull();
  });
});

describe('the daemon helper’s table request', () => {
  const fake = fileURLToPath(new URL('../../helpers/fake-conpty-helper.mjs', import.meta.url));
  const helpers: ConptyHelper[] = [];
  afterEach(async () => {
    // Idle at once, each helper closes its fake's input, and the fake exits.
    for (const helper of helpers.splice(0)) {
      const deadline = Date.now() + 5_000;
      while (helper.pid !== undefined && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 20));
      expect(helper.pid).toBeUndefined();
    }
  });

  it('returns the JSON array the helper wrote, which holds the process that asked', async () => {
    const helper = new ConptyHelper({
      worker: { file: process.execPath, args: [fake, 'serve'] },
      idleExitMs: 0,
    });
    helpers.push(helper);
    const json = await helper.processTable();
    const table = parseFastProcessTable(json!, process.pid);
    expect(table?.unread).toBe(0);
    expect(table?.processes.find((row) => row.pid === process.pid)?.commandLine).toBe('node test');
  });

  it('returns none from an executable built before the request', async () => {
    const helper = new ConptyHelper({
      worker: { file: process.execPath, args: [fake, 'no-console'] },
      idleExitMs: 0,
    });
    helpers.push(helper);
    expect(await helper.processTable()).toBeNull();
  });
});

describe('readWindowsProcessTable with the fast table', () => {
  const unreadJson = JSON.stringify(
    RAW.map((row) => (row.p === 102 ? { ...row, c: null, e: null, u: 1 as const } : row)),
  );

  it('reads the fast table and never the WMI query when the fast table is whole', async () => {
    const list = vi.fn(async () => WMI);
    const fast = vi.fn(fastSource(JSON.stringify(RAW)));
    const rows = await readWindowsProcessTable({ fast, list, now: () => NOW });
    expect(fast).toHaveBeenCalledTimes(1);
    expect(list).not.toHaveBeenCalled();
    expect(rows).toEqual(await readWindowsProcessTable({ list, now: () => NOW }));
  });

  it.each<[string, FastProcessSource]>([
    ['cannot start or answer', async () => null],
    ['throws', async () => Promise.reject(new Error('helper gone'))],
    ['answers rubbish', fastSource('{"error":"snapshot"}')],
    ['answers a table without the daemon', fastSource(JSON.stringify(RAW.slice(0, 2)))],
  ])('reads the WMI query, once and fresh, when the fast table %s', async (_name, fast) => {
    const list = vi.fn(async () => WMI);
    const rows = await readWindowsProcessTable({ fast, list, now: () => NOW });
    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith({ fresh: true });
    expect(rows.get(102)?.display).toBe(
      'node C:\\work\\café\\漢字\\run.js --label "naïve 🙂" line\\n',
    );
  });

  it('reads the WMI query when the fast table does not answer in time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const list = vi.fn(async () => WMI);
    const fast = vi.fn(() => new Promise<null>(() => {}));
    const read = readWindowsProcessTable({ fast, list, now: () => NOW });
    await vi.advanceTimersByTimeAsync(WINDOWS_FAST_READ_TIMEOUT_MS - 1);
    expect(list).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect((await read).get(101)?.command).toBe('cmd /d /s /c "npm run dev"');
    expect(fast).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith({ fresh: true });
    // The helper's own start and answer bounds, and a second.
    expect(WINDOWS_FAST_READ_TIMEOUT_MS).toBe(21_000);
  });

  it('reads the fast table again after a row it could not read, and keeps the first whole one', async () => {
    const list = vi.fn(async () => WMI);
    const fast = vi
      .fn<FastProcessSource>()
      .mockImplementationOnce(fastSource(unreadJson))
      .mockImplementationOnce(fastSource(unreadJson))
      .mockImplementationOnce(fastSource(JSON.stringify(RAW)));
    const rows = await readWindowsProcessTable({ fast, list, now: () => NOW });
    expect(fast).toHaveBeenCalledTimes(3);
    expect(list).not.toHaveBeenCalled();
    expect(rows.get(102)?.command).toBe('node C:/work/café/漢字/run.js --label "naïve 🙂" line/n');
  });

  it('reads the WMI query when three fast tables in a row have a row it could not read', async () => {
    const list = vi.fn(async () => WMI);
    const fast = vi.fn(fastSource(unreadJson));
    const rows = await readWindowsProcessTable({ fast, list, now: () => NOW });
    expect(fast).toHaveBeenCalledTimes(3);
    expect(list).toHaveBeenCalledTimes(1);
    expect(rows.get(102)?.display).toContain('naïve 🙂');
  });

  it('rejects, as before, when the fast table fails and so does the WMI query', async () => {
    const list = vi.fn(async () => Promise.reject(new Error('The process table worker stopped')));
    await expect(
      readWindowsProcessTable({ fast: async () => null, list, now: () => NOW }),
    ).rejects.toThrow(/worker stopped/);
  });

  it('bounds all three fast reads together, so the WMI read still starts within 21 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const list = vi.fn(async () => WMI);
    // Each read answers late, with a row it could not read.
    const fast = vi.fn(
      () =>
        new Promise<ReturnType<typeof parseFastProcessTable>>((resolve) =>
          setTimeout(() => resolve(parseFastProcessTable(unreadJson, SELF)), 15_000),
        ),
    );
    const read = readWindowsProcessTable({ fast, list, now: () => NOW });
    await vi.advanceTimersByTimeAsync(WINDOWS_FAST_READ_TIMEOUT_MS - 1);
    expect(list).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(list).toHaveBeenCalledWith({ fresh: true });
    expect(fast).toHaveBeenCalledTimes(2);
    expect((await read).get(101)?.command).toBe('cmd /d /s /c "npm run dev"');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fast).toHaveBeenCalledTimes(2);
  });

  it('leaves no timer behind once the fast table answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await readWindowsProcessTable({ fast: fastSource(JSON.stringify(RAW)), list: async () => [] });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the review fingerprint across the change of source', () => {
  function input() {
    const session = {
      id: '11111111-1111-4111-8111-111111111111',
      kind: 'agent',
      status: 'waiting_input',
      account_id: 1,
      agent_session_ref: 'ref',
      worktree_path: 'C:\\work\\tree',
    } as Session;
    const owner = {
      runtime_id: '22222222-2222-4222-8222-222222222222',
      incarnation: 'incarnation',
      launch_id: 'launch',
      active_session_id: session.id,
      active_segment_id: '33333333-3333-4333-8333-333333333333',
    } as RuntimeBinding;
    const state = {
      state: 'running',
      identity: { runtime_id: owner.runtime_id },
      binding: { session_id: session.id, segment_id: owner.active_segment_id },
      terminals: [
        {
          term: 'agent',
          generation: '44444444-4444-4444-8444-444444444444',
          pid: 100,
          exit_code: null,
        },
      ],
    } as unknown as RuntimeState;
    return { session, owner, state, mcp: [], stateReadAtMs: NOW };
  }

  const preflight = (read: () => ReturnType<typeof readWindowsProcessTable>) =>
    computeMigrationPreflight(input(), {
      platform: 'win32',
      consoles: async (roots) => new Map(roots.map((root) => [root, []])),
      readProcesses: read,
    });

  /**
   * The fingerprint the WMI table gave these processes before the fast table
   * existed, computed with the code at a49bd2f3. A review a client made
   * before an upgrade carries it, and must still match after.
   */
  const BEFORE = 'db8c153e3afda30b863db21a4f12b50dfa680e8ec3459308c0051f9d3d61551f';

  it('is the one a review made before the upgrade carries, from either source', async () => {
    const wmi = await preflight(() =>
      readWindowsProcessTable({ list: async () => WMI, now: () => NOW }),
    );
    const fast = await preflight(() =>
      readWindowsProcessTable({
        fast: fastSource(JSON.stringify(RAW)),
        list: async () => [],
        now: () => NOW,
      }),
    );
    expect(wmi.reason).toBeNull();
    expect(fast.processes).toEqual(wmi.processes);
    expect(wmi.processes?.map((row) => row.pid)).toEqual([101, 102, 103]);
    expect(fast.fingerprint).toBe(wmi.fingerprint);
    expect(wmi.fingerprint).toBe(BEFORE);
  });

  /**
   * A console member started before a daylight saving change: the fast table
   * gives its true creation time, and a CIM time from the WMI fallback can be
   * an hour off. When the dialog reads one source and the stop review the
   * other, the member is listed with its command once and as unread once, so
   * the fingerprints differ and the switch answers 409
   * `migration_review_changed`, stopping nothing. Pinned on 2026-12-29: the
   * WMI error cannot be shown on the test machine, so it is not corrected.
   */
  it('differs when one read takes a console member from WMI an hour off', async () => {
    const member: RawRow = {
      p: 104,
      q: 7777,
      n: 'node.exe',
      t: NOW - 7_200_000,
      c: 'node server.js',
      e: 'C:\\Program Files\\nodejs\\node.exe',
    };
    const check = (read: () => ReturnType<typeof readWindowsProcessTable>) =>
      computeMigrationPreflight(input(), {
        platform: 'win32',
        consoles: async () => new Map([[100, [{ pid: member.p, createdAtMs: member.t! }]]]),
        readProcesses: read,
      });
    const fast = await check(() =>
      readWindowsProcessTable({
        fast: fastSource(JSON.stringify([...RAW, member])),
        list: async () => [],
        now: () => NOW,
      }),
    );
    const wmi = await check(() =>
      readWindowsProcessTable({
        list: async () => [...WMI, entry({ ...member, t: member.t! + 3_600_000 })],
        now: () => NOW,
      }),
    );
    expect(fast.reason).toBeNull();
    expect(wmi.reason).toBeNull();
    expect(fast.processes?.find((row) => row.pid === 104)?.command).toBe('node server.js');
    expect(wmi.processes?.find((row) => row.pid === 104)?.command).toBe(
      '(command could not be read)',
    );
    expect(wmi.fingerprint).not.toBe(fast.fingerprint);
  });
});
