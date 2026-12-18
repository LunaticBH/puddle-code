import { describe, expect, it } from 'vitest';
import { projectRouteState } from '../../../src/features/windows/navigation/route-state';

const SESSION = '00000000-0000-4000-8000-000000000001';
const SESSION_ROUTE = `/project/0000000002/session/${SESSION}`;

describe('the history state a project route writes (memory and history M10d)', () => {
  it('names the session for a session route, with no reveal', () => {
    expect(projectRouteState(null, SESSION_ROUTE, 'k1')).toEqual({
      key: 'k1',
      usr: { notificationSession: SESSION },
    });
  });

  it('adds the chat reveal for that session when one is given', () => {
    expect(projectRouteState(null, SESSION_ROUTE, 'k2', { cursor: 'l20' })).toEqual({
      key: 'k2',
      usr: { notificationSession: SESSION, chatReveal: { session: SESSION, cursor: 'l20' } },
    });
  });

  it('ignores a reveal for a route with no session', () => {
    expect(projectRouteState(null, '/project/0000000002', 'k3', { cursor: 'l20' })).toEqual({
      key: 'k3',
      usr: null,
    });
    expect(projectRouteState(null, '/', 'k4', { cursor: 'l20' })).toEqual({ key: 'k4', usr: null });
  });

  it("keeps the current entry's other fields and replaces its key and router state", () => {
    const current = { idx: 3, key: 'old', usr: { chatReveal: { session: 'x', cursor: 'y' } } };
    expect(projectRouteState(current, SESSION_ROUTE, 'k5', { cursor: 'l20' })).toEqual({
      idx: 3,
      key: 'k5',
      usr: { notificationSession: SESSION, chatReveal: { session: SESSION, cursor: 'l20' } },
    });
    expect(current.key).toBe('old');
  });

  it('reads a current state that is not an object as empty', () => {
    for (const current of [undefined, 'text', 4])
      expect(projectRouteState(current, '/', 'k6')).toEqual({ key: 'k6', usr: null });
  });
});
