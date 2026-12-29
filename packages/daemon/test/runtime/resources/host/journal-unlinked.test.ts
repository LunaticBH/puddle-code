import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { acquireRuntimeControllerWhenAvailable } from '../../../../src/runtime/ownership/storage.js';
import {
  initialiseRuntimeMemory,
  reserveRuntimeLaunchMemory,
} from '../../../../src/runtime/resources/host/bootstrap.js';
import { hostMemoryBusy } from '../../../../src/runtime/resources/host/contention.js';
import {
  memoryPaths,
  requireMemorySidecars,
} from '../../../../src/runtime/resources/host/storage.js';

/**
 * SQLite unlinks the ledger's DELETE journal at the end of every commit, and
 * lstat on Linux and macOS can observe a journal in the middle of that unlink,
 * with a link count of 0. The check looks once more, and the second look can
 * meet the journal of a later commit in the same state. Each observation of
 * the journal's path below goes through a scripted lstat, so both looks are
 * decided by the test and nothing sleeps. scripts/acceptance/ledger-journal-race.mjs
 * counts the real race.
 */

/**
 * What the next lstats of exactly `path` do, in order. `before` runs first,
 * then the real lstat, and `unlinked` reports that file with no links. Every
 * other path, and every lstat past the script, passes through unchanged.
 */
interface Step {
  before?: () => void;
  unlinked: boolean;
}
const UNLINKED: Step = { unlinked: true };
const script = vi.hoisted(() => ({
  path: null as null | string,
  steps: [] as Array<{ before?: () => void; unlinked: boolean }>,
  /** Report no links at every look once the steps run out. */
  forever: false,
  looks: 0,
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const real = actual.lstatSync as (...args: unknown[]) => unknown;
  const lstatSync = ((path: unknown, ...rest: unknown[]) => {
    if (script.path === null || String(path) !== script.path) return real(path, ...rest);
    script.looks += 1;
    const step = script.steps.shift() ?? { unlinked: script.forever };
    step.before?.();
    const stat = real(path, ...rest) as { nlink: number | bigint };
    // Windows reads bigint stats for the exact file id: keep the requested kind.
    if (step.unlinked) stat.nlink = typeof stat.nlink === 'bigint' ? 0n : 0;
    return stat;
  }) as typeof actual.lstatSync;
  return { ...actual, default: { ...actual, lstatSync }, lstatSync };
});

const cleanup: Array<() => void> = [];
afterEach(() => {
  script.path = null;
  script.steps = [];
  script.forever = false;
  script.looks = 0;
  for (const close of cleanup.splice(0).reverse()) close();
});

function home(): string {
  // mkdtemp creates the private (0o700) home the ledger requires on POSIX.
  const made = mkdtempSync(join(tmpdir(), 'puddle-journal-unlinked-'));
  cleanup.push(() => rmSync(made, { recursive: true, force: true }));
  return made;
}

/** A real journal beside an initialised ledger, with its lstats scripted. */
function journalWith(made: string, steps: Step[], forever = false): string {
  initialiseRuntimeMemory(made);
  const journal = memoryPaths(made)!.database + '-journal';
  writeFileSync(journal, 'rollback journal fixture', { mode: 0o600 });
  script.path = journal;
  script.steps = steps;
  script.forever = forever;
  return journal;
}

function sidecarFailure(made: string): unknown {
  try {
    requireMemorySidecars(memoryPaths(made)!);
  } catch (error) {
    return error;
  }
  return undefined;
}

type Timing = Parameters<typeof reserveRuntimeLaunchMemory>[3];
/** Each start resolves to what it took, so a test can see that it went ahead. */
const starts = {
  'a controller start': async (made: string, timing: Timing) => {
    const controller = await acquireRuntimeControllerWhenAvailable(made, timing);
    cleanup.push(() => controller.release());
    return controller.record;
  },
  'a launch admission': async (made: string, timing: Timing) => {
    await reserveRuntimeLaunchMemory(
      made,
      { runtime_id: randomUUID(), incarnation: randomUUID(), launch_id: randomUUID() },
      4096,
      timing,
    );
    return 'admitted';
  },
};
const names = Object.keys(starts) as Array<keyof typeof starts>;

describe('a rollback journal seen with no links twice in a row', () => {
  it('is another writer in the ledger, not an unsafe file, after exactly two looks', () => {
    const made = home();
    journalWith(made, [UNLINKED, UNLINKED]);
    const thrown = sidecarFailure(made);
    expect(thrown).toMatchObject({
      code: 'HOST_MEMORY_JOURNAL_UNLINKED',
      message:
        'Another writer is removing the host memory ledger rollback journal: link count 0 at two observations in a row',
    });
    expect(hostMemoryBusy(thrown)).toBe(true);
    // One look and one look again: no polling loop inside the check.
    expect(script.looks).toBe(2);
    // The journal goes, and the next check passes.
    script.path = null;
    expect(sidecarFailure(made)).toBeUndefined();
  });

  it.each(names)('is waited out by %s, which then goes ahead', async (name) => {
    const made = home();
    const journal = journalWith(made, [UNLINKED, UNLINKED]);
    // The injected wait is the only lateness: the other writer's unlink ends.
    const wait = vi.fn(async () => unlinkSync(journal));
    await expect(starts[name](made, { wait })).resolves.toBeTruthy();
    expect(wait).toHaveBeenCalledOnce();
    expect(script.looks).toBeGreaterThanOrEqual(3);
  });

  it.each(names)(
    'refuses %s with a message that says so when it stays at 0 links for the whole bound',
    async (name) => {
      const made = home();
      journalWith(made, [], true);
      let clock = 0;
      const wait = vi.fn(async (ms: number) => {
        clock += ms;
      });
      const refusal = await starts[name](made, { wait, now: () => clock }).catch(
        (error: unknown) => error,
      );
      expect(wait).toHaveBeenCalledTimes(200);
      expect(wait).toHaveBeenCalledWith(25);
      expect(hostMemoryBusy(refusal)).toBe(false);
      expect((refusal as Error).message).toBe(
        'Unsafe host memory ledger rollback journal: its link count stayed 0 for the whole contention wait',
      );
      // Every attempt refused before SQLite opened, so nothing was written.
      expect(existsSync(join(made, 'runtime-controller.json'))).toBe(false);
    },
  );
});

describe('an unsafe journal at the second look', () => {
  // These hold before and after: an unsafe file is refused at once, by every
  // caller, whatever the first look saw.
  it.each(names)('with a second link is refused at once by %s', async (name) => {
    const made = home();
    const journal = journalWith(made, [
      UNLINKED,
      { before: () => linkSync(journal, `${journal}-second`), unlinked: false },
    ]);
    const wait = vi.fn(async () => {});
    await expect(starts[name](made, { wait })).rejects.toThrow(
      'Unsafe host memory ledger file link count: managed-memory.sqlite-journal (2)',
    );
    expect(wait).not.toHaveBeenCalled();
  });

  // Windows does not check POSIX permission bits (the file id check stands in).
  it.skipIf(process.platform === 'win32').each(names)(
    'with no links but open to others is refused at once by %s',
    async (name) => {
      const made = home();
      const journal = journalWith(made, [
        UNLINKED,
        { before: () => chmodSync(journal, 0o644), unlinked: true },
      ]);
      const wait = vi.fn(async () => {});
      await expect(starts[name](made, { wait })).rejects.toThrow(
        'Unsafe host memory ledger file permissions: managed-memory.sqlite-journal',
      );
      expect(wait).not.toHaveBeenCalled();
    },
  );
});
