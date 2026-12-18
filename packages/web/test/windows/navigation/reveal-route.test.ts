import { describe, expect, it } from 'vitest';
import { desktopProjectRevealSchema, desktopProjectRouteSchema } from '@puddle/shared';
import { readChatReveal } from '../../../src/features/chat/reveal/state';
import {
  revealAfterRoute,
  routeReveal,
  routeRequest,
  type RevealAfterRouteInput,
} from '../../../src/features/windows/navigation/reveal-route';

const PROFILE = '0000000001';
const SESSION = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const ROUTE = `/project/0000000002/session/${SESSION}`;
const state = (session: string, cursor = 'l20') => ({ chatReveal: { session, cursor } });

describe('routeReveal (memory and history M10d)', () => {
  it("is the router state's reveal for the session the path names", () => {
    expect(routeReveal(ROUTE, state(SESSION))).toEqual({ session: SESSION, cursor: 'l20' });
  });

  it('is null for a reveal of another session', () => {
    expect(routeReveal(ROUTE, state(OTHER))).toBeNull();
  });

  it('is null for a path with no session', () => {
    for (const path of ['/', '/project/0000000002', '/settings', `/archive/${SESSION}`])
      expect(routeReveal(path, state(SESSION))).toBeNull();
  });

  it('is null for state that is not a reveal', () => {
    for (const bad of [
      null,
      undefined,
      'l20',
      {},
      { chatReveal: null },
      { chatReveal: { session: SESSION } },
      { chatReveal: { session: SESSION, cursor: '' } },
      { chatReveal: { session: SESSION, cursor: 7 } },
      state(SESSION, 'x'.repeat(1025)),
    ])
      expect(routeReveal(ROUTE, bad)).toBeNull();
  });
});

describe('routeRequest (memory and history M10d)', () => {
  const reveal = { session: SESSION, cursor: 'l20' };

  it('carries the cursor only to a shell with the flag', () => {
    expect(routeRequest(PROFILE, ROUTE, reveal, true)).toEqual({
      profileId: PROFILE,
      route: ROUTE,
      reveal: { cursor: 'l20' },
    });
  });

  it('never sends the field to an older shell, or with no reveal', () => {
    for (const request of [
      routeRequest(PROFILE, ROUTE, reveal, false),
      routeRequest(PROFILE, ROUTE, null, true),
      routeRequest(PROFILE, ROUTE, null, false),
    ]) {
      expect(request).toEqual({ profileId: PROFILE, route: ROUTE });
      expect('reveal' in request).toBe(false);
    }
  });

  it('sends only a reveal main accepts', () => {
    for (const cursor of ['l', 'x'.repeat(1024)]) {
      const read = readChatReveal(state(SESSION, cursor));
      expect(read).not.toBeNull();
      expect(desktopProjectRevealSchema.safeParse({ cursor }).success).toBe(true);
      expect(
        desktopProjectRouteSchema.safeParse(routeRequest(PROFILE, ROUTE, read, true)).success,
      ).toBe(true);
    }
    const long = 'x'.repeat(1025);
    expect(readChatReveal(state(SESSION, long))).toBeNull();
    expect(desktopProjectRevealSchema.safeParse({ cursor: long }).success).toBe(false);
  });
});

describe('revealAfterRoute (memory and history M10d)', () => {
  const base: RevealAfterRouteInput = {
    reveal: true,
    handled: true,
    flag: false,
    carried: false,
    superseded: false,
  };
  const rows: [Partial<RevealAfterRouteInput>, ReturnType<typeof revealAfterRoute>][] = [
    [{ reveal: false }, 'none'],
    [{ reveal: false, handled: false }, 'none'],
    [{ reveal: false, flag: true }, 'none'],
    [{ handled: false }, 'local'],
    [{ handled: false, flag: true }, 'local'],
    [{ handled: false, superseded: true }, 'local'],
    [{ carried: true }, 'carried'],
    [{ carried: true, flag: true }, 'carried'],
    [{ carried: true, superseded: true }, 'carried'],
    [{ superseded: true }, 'none'],
    [{ superseded: true, flag: true }, 'none'],
    [{ flag: true }, 'sent'],
    [{}, 'dropped'],
  ];

  it.each(rows)('%o answers %s', (row, answer) => {
    expect(revealAfterRoute({ ...base, ...row })).toBe(answer);
  });

  it('says dropped only when handled, with no flag, not carried and not superseded', () => {
    const flags = [false, true];
    for (const reveal of flags)
      for (const handled of flags)
        for (const flag of flags)
          for (const carried of flags)
            for (const superseded of flags) {
              const answer = revealAfterRoute({ reveal, handled, flag, carried, superseded });
              expect(answer === 'dropped').toBe(
                reveal && handled && !flag && !carried && !superseded,
              );
            }
  });
});
