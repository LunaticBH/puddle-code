import { describe, expect, it, vi } from 'vitest';
import { OwnerActivity } from '../../../src/sessions/migration/owner-activity.js';

/**
 * What counts as the owner's typing (K13 review). A terminal answers its
 * program's queries and reports the pointer on its own, with nobody at the
 * keyboard, so only input that is more than those shapes withdraws a second
 * decision stored for the session. Keystrokes, pastes, clicks and the wheel
 * still do.
 */

function activity() {
  const redecisions = {
    hasPending: () => true,
    cancelSession: vi.fn((sessionId: string) => [
      { runtimeId: 'runtime', limitId: 'limit', sessionId },
    ]),
  };
  return { owner: new OwnerActivity({ redecisions }), redecisions };
}

/** Whether this one stdin message counts as the owner's use. */
function counts(data: string): boolean {
  const { owner, redecisions } = activity();
  owner.input('session-1', data);
  const cancelled = redecisions.cancelSession.mock.calls.length > 0;
  expect(owner.since('session-1', 0)).toBe(cancelled);
  return cancelled;
}

describe('owner typing for automatic continue', () => {
  it.each([
    ['a focus in report', '\x1b[I'],
    ['a focus out report', '\x1b[O'],
    ['a cursor position report', '\x1b[12;40R'],
    ['a foreground colour reply ended by ST', '\x1b]10;rgb:e6e6/e6e6/e6e6\x1b\\'],
    ['a background colour reply ended by BEL', '\x1b]11;rgb:0000/0a0a/1414\x07'],
    ['a cursor colour reply', '\x1b]12;rgb:ffff/ffff/ffff\x1b\\'],
    ['a palette colour reply', '\x1b]4;1;rgb:cdcd/0000/0000\x1b\\'],
    ['a private mode report', '\x1b[?2004;1$y'],
    ['an ANSI mode report', '\x1b[4;2$y'],
    ['a terminal version reply', '\x1bP>|xterm.js(6.0.0)\x1b\\'],
    ['a tertiary attributes reply', '\x1bP!|00000000\x1b\\'],
    ['SGR pointer motion with no button', '\x1b[<35;12;5M'],
    ['SGR pointer motion with Shift held', '\x1b[<39;12;5M'],
    ['SGR motion while a button is held', '\x1b[<32;13;5M'],
    ['legacy pointer motion with no button', '\x1b[MC!!'],
    ['a focus report with a colour reply', '\x1b[I\x1b]11;rgb:0000/0a0a/1414\x1b\\'],
    ['several motion reports at once', '\x1b[<35;1;1M\x1b[<35;2;1M\x1b[<35;3;1M'],
  ])('is not %s', (_name, data) => {
    expect(counts(data)).toBe(false);
  });

  it.each([
    ['a letter', 'y'],
    ['a line', 'git status\r'],
    ['an arrow key', '\x1b[A'],
    ['modified F3, shaped like a cursor report', '\x1b[1;2R'],
    ['a bracketed paste', '\x1b[200~notes\x1b[201~'],
    ['an SGR click', '\x1b[<0;12;5M'],
    ['an SGR button release', '\x1b[<0;12;5m'],
    ['an SGR wheel step', '\x1b[<64;12;5M'],
    ['a legacy click', '\x1b[M !!'],
    ['a key sent with a focus report', '\x1b[Iy'],
    ['a key sent with pointer motion', '\x1b[<35;12;5Mq'],
  ])('is %s', (_name, data) => {
    expect(counts(data)).toBe(true);
  });
});

/**
 * Shell exits a shutdown ends (account switching K26.17, check finding 5). A
 * still-connected daemon records them live, before any reboot mark exists,
 * when the owner stops for a signal with its evidence written. They are read
 * a microtask later, after the transaction that recorded them.
 */
describe('shell exits at a signal shutdown', () => {
  function listening({
    signalEnded,
    ...redecisions
  }: {
    signalEnded?: () => boolean;
    rebootEnded?: () => boolean;
  }) {
    let listener: ((sessionId: string, type: string) => void) | null = null;
    const cancelSession = vi.fn((sessionId: string) => [
      { runtimeId: 'runtime', limitId: 'limit', sessionId },
    ]);
    const owner = new OwnerActivity({
      redecisions: { hasPending: () => true, cancelSession, ...redecisions },
      ...(signalEnded ? { signalEnded } : {}),
      events: {
        onRecord: (fn: (sessionId: string, type: string) => void) => {
          listener = fn;
          return () => {};
        },
      } as never,
    });
    return { owner, cancelSession, record: (type: string) => listener!('session-1', type) };
  }

  it('is not the owner when the owner recorded a signal shutdown this boot', async () => {
    const { cancelSession, record } = listening({ signalEnded: () => true });
    record('runtime_shell_exited');
    await Promise.resolve();
    expect(cancelSession).not.toHaveBeenCalled();
  });

  it('is read after its transaction, so a mark written later still counts', async () => {
    let marked = false;
    const { owner, cancelSession, record } = listening({ rebootEnded: () => marked });
    record('runtime_shell_exited');
    marked = true;
    await Promise.resolve();
    expect(cancelSession).not.toHaveBeenCalled();
    expect(owner.since('session-1', 0)).toBe(false);
  });

  it('is still the owner otherwise', async () => {
    const { cancelSession, record } = listening({ signalEnded: () => false });
    record('runtime_shell_exited');
    await Promise.resolve();
    expect(cancelSession).toHaveBeenCalledOnce();
  });
});
