import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  linkSync,
  lstatSync,
  mkdtempSync,
  openSync,
  rmSync,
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
import {
  hostMemoryBusy,
  hostMemoryContentionEnded,
} from '../../../../src/runtime/resources/host/contention.js';
import { HostMemoryLedger } from '../../../../src/runtime/resources/host/ledger.js';
import {
  HOST_MEMORY_JOURNAL_PENDING,
  HostMemoryJournalPending,
  journalDeletePending,
  memoryPaths,
  requireMemorySidecars,
} from '../../../../src/runtime/resources/host/storage.js';

/**
 * Another ledger writer removes its rollback journal at the end of every
 * commit. On Windows the name is "delete pending" until the deleting handle
 * closes: lstat still sees it, but every open of it is refused with
 * ERROR_ACCESS_DENIED (NTSTATUS 0xC0000056), which libuv reports as EPERM.
 * scripts/acceptance/ledger-journal-race.mjs counts this state in a real race.
 */

/** A refusal the next lstat of exactly this path throws, standing in for an older Windows build. */
const lstatRefusal = vi.hoisted(() => ({ path: null as null | string, error: null as unknown }));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const lstatSync = ((path: Parameters<typeof actual.lstatSync>[0], ...rest: unknown[]) => {
    if (lstatRefusal.path !== null && String(path) === lstatRefusal.path) {
      lstatRefusal.path = null;
      throw lstatRefusal.error;
    }
    return (actual.lstatSync as (...args: unknown[]) => unknown)(path, ...rest);
  }) as typeof actual.lstatSync;
  return { ...actual, default: { ...actual, lstatSync }, lstatSync };
});

const cleanup: Array<() => void> = [];
afterEach(() => {
  lstatRefusal.path = null;
  for (const close of cleanup.splice(0).reverse()) close();
});

function home(): string {
  // mkdtemp creates the private (0o700) home the ledger requires on POSIX.
  const made = mkdtempSync(join(tmpdir(), 'puddle-journal-pending-'));
  cleanup.push(() => rmSync(made, { recursive: true, force: true }));
  return made;
}

/** libuv on Windows: UV_FS_O_TEMPORARY opens with DELETE access and FILE_FLAG_DELETE_ON_CLOSE. */
const UV_FS_O_TEMPORARY = 0x40;

/**
 * Put `file` in the delete pending state by hand: a delete-on-close handle
 * closes while another handle stays open. The returned function closes the
 * last handle, which removes the name, as the other writer's close does.
 */
function deletePending(file: string): () => void {
  const keep = openSync(file, constants.O_RDONLY);
  let open = true;
  const release = () => {
    if (!open) return;
    open = false;
    closeSync(keep);
  };
  cleanup.push(release);
  closeSync(openSync(file, constants.O_RDONLY | UV_FS_O_TEMPORARY));
  // The state the gate met: the name is observed, its open is refused.
  expect(lstatSync(file, { bigint: true }).isFile()).toBe(true);
  expect(() => closeSync(openSync(file, constants.O_RDONLY))).toThrow(
    expect.objectContaining({ code: 'EPERM', syscall: 'open' }),
  );
  return release;
}

/**
 * Deny every access to `file` by emptying its DACL. Node reports the refused
 * open as EPERM, exactly as for a delete pending name. The cleanup restores
 * the inherited ACL first, since the empty one also refuses the removal.
 */
function denied(file: string): void {
  execFileSync('icacls', [file, '/inheritance:r'], { windowsHide: true, stdio: 'ignore' });
  cleanup.push(() =>
    execFileSync('icacls', [file, '/reset'], { windowsHide: true, stdio: 'ignore' }),
  );
  expect(() => closeSync(openSync(file, constants.O_RDONLY))).toThrow(
    expect.objectContaining({ code: 'EPERM', syscall: 'open' }),
  );
}

/** Creates the private ledger folder when it is missing. */
function journalOf(made: string): string {
  return memoryPaths(made)!.database + '-journal';
}

function sidecarFailure(made: string): unknown {
  try {
    requireMemorySidecars(memoryPaths(made)!);
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('the classification of a journal being removed', () => {
  const journal = join('runtime-claims', 'managed-memory.sqlite-journal');
  const refused = (fields: Record<string, unknown>) =>
    Object.assign(new Error('EPERM: operation not permitted'), {
      code: 'EPERM',
      syscall: 'open',
      path: journal,
      ...fields,
    });

  it('names only a Windows lstat or open of that journal refused with EPERM', () => {
    expect(journalDeletePending(refused({}), journal, 'win32')).toBe(true);
    // Builds whose libuv has no by-name stat open the name inside lstat.
    expect(journalDeletePending(refused({ syscall: 'lstat' }), journal, 'win32')).toBe(true);
    expect(journalDeletePending(refused({}), journal, 'linux')).toBe(false);
    expect(journalDeletePending(refused({}), journal, 'darwin')).toBe(false);
    expect(journalDeletePending(refused({ syscall: 'lstat' }), journal, 'linux')).toBe(false);
    expect(journalDeletePending(refused({ code: 'EACCES' }), journal, 'win32')).toBe(false);
    expect(journalDeletePending(refused({ code: 'EBUSY' }), journal, 'win32')).toBe(false);
    expect(journalDeletePending(refused({ syscall: 'stat' }), journal, 'win32')).toBe(false);
    expect(journalDeletePending(refused({ syscall: 'fstat' }), journal, 'win32')).toBe(false);
    expect(journalDeletePending(refused({ path: `${journal}-other` }), journal, 'win32')).toBe(
      false,
    );
    expect(journalDeletePending(new Error('plain'), journal, 'win32')).toBe(false);
    expect(journalDeletePending(null, journal, 'win32')).toBe(false);
  });

  it('is contention to every caller that waits for another writer', () => {
    const error = new HostMemoryJournalPending(refused({}));
    expect(error.code).toBe(HOST_MEMORY_JOURNAL_PENDING);
    expect(error.message).toBe(
      'The host memory ledger rollback journal could not be opened (delete pending or access denied)',
    );
    expect(hostMemoryBusy(error)).toBe(true);
    expect((error.cause as NodeJS.ErrnoException).code).toBe('EPERM');
    expect(hostMemoryBusy(refused({}))).toBe(false);
  });

  it('becomes a plain refusal, no longer contention, once a wait ends', () => {
    const cause = refused({});
    const ended = hostMemoryContentionEnded(new HostMemoryJournalPending(cause));
    expect(ended).toBeInstanceOf(Error);
    expect(ended).not.toBeInstanceOf(HostMemoryJournalPending);
    expect(hostMemoryBusy(ended)).toBe(false);
    expect((ended as Error).message).toMatch(/^Unsafe host memory ledger rollback journal/);
    expect((ended as Error).cause).toBe(cause);
    // SQLITE_BUSY and any other error end exactly as they were thrown.
    const busy = Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
    expect(hostMemoryContentionEnded(busy)).toBe(busy);
    expect(hostMemoryContentionEnded(cause)).toBe(cause);
  });
});

describe('a journal whose lstat is refused', () => {
  // Every OS: the injected refusal is what an older Windows build's lstat
  // throws for a delete pending name. Only Windows classifies it.
  it('is the same state on Windows and an EPERM refusal elsewhere', () => {
    const made = home();
    const journal = journalOf(made);
    writeFileSync(journal, 'rollback journal fixture', { mode: 0o600 });
    const refusal = Object.assign(new Error('EPERM: operation not permitted, lstat'), {
      code: 'EPERM',
      errno: -4048,
      syscall: 'lstat',
      path: journal,
    });
    lstatRefusal.path = journal;
    lstatRefusal.error = refusal;
    const thrown = sidecarFailure(made);
    expect(lstatRefusal.path).toBeNull();
    if (process.platform === 'win32') {
      expect(thrown).toBeInstanceOf(HostMemoryJournalPending);
      expect((thrown as Error).cause).toBe(refusal);
    } else {
      expect(thrown).toBe(refusal);
      expect(hostMemoryBusy(thrown)).toBe(false);
    }
    // The next check observes the journal afresh.
    expect(sidecarFailure(made)).toBeUndefined();
  });
});

// Windows only: delete pending is a Windows file state. POSIX unlink removes
// the name at once, and 0x40 is O_CREAT to a POSIX open. icacls is Windows.
describe.skipIf(process.platform !== 'win32')('a delete pending rollback journal', () => {
  it('is another writer in the ledger, not an unsafe file', () => {
    const made = home();
    const journal = journalOf(made);
    writeFileSync(journal, 'rollback journal fixture', { mode: 0o600 });
    const release = deletePending(journal);
    const thrown = sidecarFailure(made);
    expect(thrown).toBeInstanceOf(HostMemoryJournalPending);
    expect(hostMemoryBusy(thrown)).toBe(true);
    expect((thrown as Error).cause).toMatchObject({ code: 'EPERM', syscall: 'open' });
    // The writer's handle closes, the name goes, and the next check passes.
    release();
    expect(sidecarFailure(made)).toBeUndefined();
  });

  it('is waited out by a controller start, which then takes the controller', async () => {
    const made = home();
    initialiseRuntimeMemory(made);
    const journal = journalOf(made);
    writeFileSync(journal, 'rollback journal fixture', { mode: 0o600 });
    const release = deletePending(journal);
    // The injected wait is the only lateness: it ends the other writer's removal.
    const wait = vi.fn(async () => release());
    const controller = await acquireRuntimeControllerWhenAvailable(made, { wait });
    cleanup.push(() => controller.release());
    expect(wait).toHaveBeenCalledOnce();
    expect(controller.record).toMatchObject({ epoch: 1, active: true });
  });

  it('refuses a controller start as unsafe once its bound ends, with the refused open as cause', async () => {
    const made = home();
    initialiseRuntimeMemory(made);
    const journal = journalOf(made);
    writeFileSync(journal, 'rollback journal fixture', { mode: 0o600 });
    deletePending(journal);
    let clock = 0;
    const wait = vi.fn(async () => {
      clock += 6000;
    });
    const refusal = await acquireRuntimeControllerWhenAvailable(made, {
      wait,
      now: () => clock,
    }).catch((error: unknown) => error);
    expect(refusal).not.toBeInstanceOf(HostMemoryJournalPending);
    expect(hostMemoryBusy(refusal)).toBe(false);
    expect((refusal as Error).message).toMatch(/^Unsafe host memory ledger rollback journal/);
    expect((refusal as Error).cause).toMatchObject({ code: 'EPERM', syscall: 'open' });
    expect(wait).toHaveBeenCalledOnce();
  });

  it.each(['managed-memory.sqlite', 'managed-memory.seal'])(
    'never tolerates a delete pending %s',
    (name) => {
      const made = home();
      initialiseRuntimeMemory(made);
      const file = join(made, 'runtime-claims', name);
      deletePending(file);
      let thrown: unknown;
      try {
        HostMemoryLedger.openExisting(made)?.close();
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toMatchObject({ code: 'EPERM', syscall: 'open' });
      expect(hostMemoryBusy(thrown)).toBe(false);
    },
  );
});

describe.skipIf(process.platform !== 'win32')('a journal denied by its ACL', () => {
  const starts = {
    'a controller start': (
      made: string,
      timing: Parameters<typeof reserveRuntimeLaunchMemory>[3],
    ) => acquireRuntimeControllerWhenAvailable(made, timing),
    'a launch admission': (
      made: string,
      timing: Parameters<typeof reserveRuntimeLaunchMemory>[3],
    ) =>
      reserveRuntimeLaunchMemory(
        made,
        { runtime_id: randomUUID(), incarnation: randomUUID(), launch_id: randomUUID() },
        4096,
        timing,
      ),
  };

  // Node cannot tell an ACL denial from a delete pending name: both are EPERM.
  it.each(Object.keys(starts) as Array<keyof typeof starts>)(
    'waits out the whole bound in 25 ms steps, then refuses %s as unsafe',
    async (name) => {
      const made = home();
      initialiseRuntimeMemory(made);
      const journal = journalOf(made);
      writeFileSync(journal, 'rollback journal fixture', { mode: 0o600 });
      denied(journal);
      expect(sidecarFailure(made)).toBeInstanceOf(HostMemoryJournalPending);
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
      expect((refusal as Error).message).toMatch(/^Unsafe host memory ledger rollback journal/);
      expect((refusal as Error).cause).toMatchObject({ code: 'EPERM', syscall: 'open' });
      // Every attempt refused before SQLite opened, so nothing was written.
      expect(existsSync(join(made, 'runtime-controller.json'))).toBe(false);
    },
  );

  it('with a second link is refused at once from the observation, before any open', async () => {
    const made = home();
    initialiseRuntimeMemory(made);
    const journal = journalOf(made);
    writeFileSync(journal, 'rollback journal fixture', { mode: 0o600 });
    linkSync(journal, `${journal}-second`);
    denied(journal);
    expect(lstatSync(journal).nlink).toBe(2);
    const thrown = sidecarFailure(made);
    expect(thrown).toMatchObject({
      message: 'Unsafe host memory ledger file link count: managed-memory.sqlite-journal (2)',
    });
    expect(hostMemoryBusy(thrown)).toBe(false);
    const wait = vi.fn(async () => {});
    await expect(acquireRuntimeControllerWhenAvailable(made, { wait })).rejects.toThrow(
      'link count',
    );
    expect(wait).not.toHaveBeenCalled();
  });
});
