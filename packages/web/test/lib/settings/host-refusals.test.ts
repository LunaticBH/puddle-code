/**
 * A Windows host refuses a continue message its resume launch could not carry, which a Linux or
 * macOS host accepts (SPEC §5, §11). "Sync locally" sends every synced Sessions key in one patch,
 * so that refusal must not drop the other keys, and this window must not export its own old
 * message back over the shared store (which would undo the other host's edit there).
 */
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../src/lib/transport/api';
import {
  holdRefused,
  patchSkippingRefused,
  refusedField,
  type HeldField,
} from '../../../src/lib/settings/host-refusals';
import {
  applyImport,
  collectExport,
  type SyncSources,
} from '../../../src/lib/settings/settings-sync-manifest';

const refusal = () =>
  new ApiError(
    400,
    'invalid_continue_prompt',
    'On a Windows host the continue message must be a single line.',
  );

/** A Windows host's settings route: a changed multi-line continue message is refused whole. */
function windowsHost(settings: Record<string, unknown>) {
  const sent: Record<string, unknown>[] = [];
  const send = (patch: Record<string, unknown>, onError: (error: unknown) => void) => {
    sent.push(patch);
    const value = patch.autoContinueTemplate;
    if (
      typeof value === 'string' &&
      value !== settings.autoContinueTemplate &&
      value.includes('\n')
    ) {
      onError(refusal());
      return;
    }
    Object.assign(settings, patch);
  };
  return { send, sent };
}

describe('a synced setting this host refuses', () => {
  it('names only the host-specific refusal of a key the patch carried', () => {
    expect(refusedField({ autoContinueTemplate: 'x' }, refusal())).toBe('autoContinueTemplate');
    expect(refusedField({ restartTemplate: 'x' }, refusal())).toBeNull();
    expect(
      refusedField({ autoContinueTemplate: 'x' }, new ApiError(400, 'invalid_request', 'bad')),
    ).toBeNull();
    expect(refusedField({ autoContinueTemplate: 'x' }, new Error('offline'))).toBeNull();
  });

  it('still applies the other keys, and exports the store value back unchanged', () => {
    const settings: Record<string, unknown> = {
      autoContinueTemplate: 'Go on.',
      restartTemplate: 'Old restart.',
    };
    const host = windowsHost(settings);
    // The store as another host (Linux) left it: a two-line message and a new restart template.
    const incoming = {
      sessions: { restartTemplate: 'New restart.', autoContinueTemplate: 'Go on.\nThen check.' },
    };
    const held: HeldField[] = [];
    const refused = vi.fn();
    const other = vi.fn();
    const local = { ...settings };
    applyImport(
      incoming,
      {
        setClient: () => {},
        setTheme: () => {},
        patchProfileColumns: () => {},
        createScratchpad: () => {},
        patchProfileSettings: (p) =>
          patchSkippingRefused(
            host.send,
            p,
            (key, error) => {
              refused(key, error);
              held.push({ key, incoming: p[key], local: local[key] });
            },
            other,
          ),
      },
      { profileSettings: local, scratchpad: [] },
      ['sessions'],
    );
    expect(host.sent).toEqual([
      { restartTemplate: 'New restart.', autoContinueTemplate: 'Go on.\nThen check.' },
      { restartTemplate: 'New restart.' },
    ]);
    expect(refused).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
    expect(settings).toEqual({ autoContinueTemplate: 'Go on.', restartTemplate: 'New restart.' });

    // The next export pass sees the store unchanged, so it writes nothing.
    const sources: SyncSources = {
      client: {},
      theme: undefined,
      profileSettings: settings,
      profile: {},
      scratchpad: [],
    };
    const doc = holdRefused(collectExport(['sessions'], sources), held, settings);
    expect(JSON.stringify(doc)).toBe(JSON.stringify(incoming));
  });

  it('exports a local edit made after the refusal', () => {
    const held: HeldField[] = [
      { key: 'autoContinueTemplate', incoming: 'Go on.\nThen check.', local: 'Go on.' },
    ];
    const edited = { autoContinueTemplate: 'Carry on.' };
    expect(holdRefused({ sessions: { ...edited } }, held, edited)).toEqual({
      sessions: { autoContinueTemplate: 'Carry on.' },
    });
  });

  it('reports any other failure and sends nothing more', () => {
    const send = vi.fn((_p: Record<string, unknown>, onError: (e: unknown) => void) =>
      onError(new Error('offline')),
    );
    const refused = vi.fn();
    const other = vi.fn();
    patchSkippingRefused(send, { autoContinueTemplate: 'x', restartTemplate: 'y' }, refused, other);
    expect(send).toHaveBeenCalledOnce();
    expect(refused).not.toHaveBeenCalled();
    expect(other).toHaveBeenCalledOnce();
  });

  it('sends nothing more when the refused key was the only one', () => {
    const settings: Record<string, unknown> = { autoContinueTemplate: 'Go on.' };
    const host = windowsHost(settings);
    patchSkippingRefused(host.send, { autoContinueTemplate: 'A.\nB.' }, () => {});
    expect(host.sent).toHaveLength(1);
  });
});
