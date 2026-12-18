import { afterEach, describe, expect, it } from 'vitest';
import {
  clearRestoreReveal,
  heldRestoreReveal,
  holdRestoreReveal,
  releaseRestoreReveal,
  takeRestoreReveal,
  type RestoreReveal,
} from '../../../src/features/windows/navigation/restore-reveal';

const PROFILE = '0000000001';
const SESSION = '00000000-0000-4000-8000-000000000001';
const ROUTE = `/project/0000000002/session/${SESSION}`;
const entry = (cursor = 'l20', route = ROUTE): RestoreReveal => ({
  profileId: PROFILE,
  route,
  session: SESSION,
  cursor,
  carried: false,
  superseded: false,
});

afterEach(() => clearRestoreReveal());

describe('the restore slot (memory and history M10d)', () => {
  it('holds the very entry it was given', () => {
    const given = entry();
    expect(holdRestoreReveal(given)).toBe(given);
    expect(heldRestoreReveal()).toBe(given);
  });

  it('holds one entry, and a newer hold supersedes the one it displaces', () => {
    const first = holdRestoreReveal(entry('l1'));
    const second = holdRestoreReveal(entry('l2'));
    expect(first.superseded).toBe(true);
    expect(second.superseded).toBe(false);
    expect(heldRestoreReveal()).toBe(second);
    expect(takeRestoreReveal(PROFILE, ROUTE)).toEqual({ session: SESSION, cursor: 'l2' });
  });

  it('is taken once only, for the same profile and route, and marks the entry carried', () => {
    const held = holdRestoreReveal(entry());
    expect(takeRestoreReveal('0000000009', ROUTE)).toBeNull();
    expect(takeRestoreReveal(PROFILE, '/project/0000000002')).toBeNull();
    expect(takeRestoreReveal(null, ROUTE)).toBeNull();
    expect(held.carried).toBe(false);
    expect(takeRestoreReveal(PROFILE, ROUTE)).toEqual({ session: SESSION, cursor: 'l20' });
    expect(held.carried).toBe(true);
    expect(heldRestoreReveal()).toBeNull();
    expect(takeRestoreReveal(PROFILE, ROUTE)).toBeNull();
  });

  it('never marks a taken entry superseded', () => {
    const taken = holdRestoreReveal(entry('l1'));
    takeRestoreReveal(PROFILE, ROUTE);
    holdRestoreReveal(entry('l2'));
    clearRestoreReveal();
    expect(taken).toMatchObject({ carried: true, superseded: false });
  });

  it('releases only its own entry and marks nothing superseded', () => {
    const first = holdRestoreReveal(entry('l1'));
    const second = holdRestoreReveal(entry('l2'));
    releaseRestoreReveal(first);
    expect(heldRestoreReveal()).toBe(second);
    expect(second.superseded).toBe(false);
    releaseRestoreReveal(second);
    expect(heldRestoreReveal()).toBeNull();
    expect(second.superseded).toBe(false);
    expect(second.carried).toBe(false);
  });

  it('is emptied by a clear, which supersedes the entry it held', () => {
    const held = holdRestoreReveal(entry());
    clearRestoreReveal();
    expect(held.superseded).toBe(true);
    expect(heldRestoreReveal()).toBeNull();
    expect(takeRestoreReveal(PROFILE, ROUTE)).toBeNull();
    clearRestoreReveal();
    expect(heldRestoreReveal()).toBeNull();
  });
});
