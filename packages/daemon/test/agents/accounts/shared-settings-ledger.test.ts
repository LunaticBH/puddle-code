import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LEDGER_FILE } from '../../../src/agents/accounts/shared-files.js';
import { syncKeyOverlay, type KeyOverlay } from '../../../src/agents/accounts/shared-keys.js';

/**
 * The settings overlay's ledger when a write fails partway (SPEC §5, "Shared
 * profile config"). A failed ledger or settings write must never leave a key
 * Puddle wrote looking like the account's own value, or one Puddle may
 * overwrite looking like a local change.
 */

/** Set by a test: decides whether one `updateJsonFile` call fails before writing. */
let failWrite: ((file: string) => boolean) | null = null;

vi.mock('../../../src/agents/accounts/json-file.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/agents/accounts/json-file.js')>();
  return {
    ...actual,
    updateJsonFile: (...args: Parameters<typeof actual.updateJsonFile>) => {
      if (failWrite?.(args[0])) throw new Error(`${basename(args[0])}: injected failure`);
      return actual.updateJsonFile(...args);
    },
  };
});

let root: string;
let account: string;
let overlay: KeyOverlay;

beforeEach(() => {
  failWrite = null;
  root = mkdtempSync(join(tmpdir(), 'puddle-key-ledger-'));
  account = join(root, 'account');
  mkdirSync(account);
  overlay = {
    category: 'settings',
    ledgerField: 'settings',
    source: join(root, 'overlay.json'),
    target: join(account, 'settings.json'),
    reserved: {},
    problem: () => undefined,
  };
});

const writeOverlay = (value: unknown) => writeFileSync(overlay.source, JSON.stringify(value));
const settings = () => JSON.parse(readFileSync(overlay.target, 'utf8')) as Record<string, unknown>;
const isLedger = (file: string) => basename(file) === LEDGER_FILE;
const isSettings = (file: string) => file === overlay.target;
const item = (name: string, state: string, changed: boolean) =>
  expect.objectContaining({ category: 'settings', name, state, changed }) as unknown;

/** Runs one apply that tolerates the injected failure, as boot upkeep would. */
function applyTolerant(): void {
  try {
    syncKeyOverlay(account, overlay, true);
  } catch {
    // The injected failure: the next pass must still settle correctly.
  }
}

describe('ledger write failures', () => {
  it('still removes a value Puddle wrote when the ledger write after it failed', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    writeOverlay({ model: 'opus', theme: 'dark' });
    // Fails every ledger write made once settings.json already holds the value.
    failWrite = (file) => {
      if (!isLedger(file)) return false;
      try {
        return settings().model === 'opus';
      } catch {
        return false;
      }
    };
    applyTolerant();
    expect(settings().model).toBe('opus');
    failWrite = null;

    // A plain pass, then the owner drops the key.
    syncKeyOverlay(account, overlay, true);
    writeOverlay({ theme: 'dark' });
    const items = syncKeyOverlay(account, overlay, true);

    expect(settings().model).toBeUndefined();
    expect(items).toEqual([item('model', 'in_sync', true), item('theme', 'in_sync', false)]);
  });

  it('still carries a new overlay value when the settings write failed after the intent', () => {
    writeOverlay({ model: 'opus' });
    syncKeyOverlay(account, overlay, true);
    writeOverlay({ model: 'sonnet' });
    failWrite = isSettings;
    applyTolerant();
    expect(settings().model).toBe('opus');
    failWrite = null;

    const items = syncKeyOverlay(account, overlay, true);

    expect(items).toEqual([item('model', 'in_sync', true)]);
    expect(settings().model).toBe('sonnet');
  });

  it('drops an unfinished intent for a key the overlay no longer names', () => {
    writeOverlay({ model: 'opus' });
    failWrite = isSettings;
    applyTolerant();
    failWrite = null;
    writeOverlay({});

    expect(syncKeyOverlay(account, overlay, true)).toEqual([]);
    const file = join(account, LEDGER_FILE);
    const ledger = existsSync(file)
      ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>)
      : {};
    expect(ledger.settings ?? {}).toEqual({});
  });

  it('keeps a value changed in the account as a local change after an unfinished intent', () => {
    writeOverlay({ model: 'opus' });
    syncKeyOverlay(account, overlay, true);
    writeOverlay({ model: 'sonnet' });
    failWrite = isSettings;
    applyTolerant();
    failWrite = null;
    writeFileSync(overlay.target, JSON.stringify({ model: 'haiku' }));

    expect(syncKeyOverlay(account, overlay, true)).toEqual([item('model', 'local_change', false)]);
    expect(settings().model).toBe('haiku');
  });
});
