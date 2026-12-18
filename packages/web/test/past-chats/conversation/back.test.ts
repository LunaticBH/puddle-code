import { describe, expect, it } from 'vitest';
import type { DesktopWindowIdentity } from '@puddle/shared';
import { backTarget } from '../../../src/features/past-chats/conversation/back';

const host: DesktopWindowIdentity = { id: 'window-host', kind: 'host' };
const project = {
  id: 'window-project',
  kind: 'project',
  profileId: '0000000001',
  projectId: '0000000002',
} as DesktopWindowIdentity;
const pane = {
  id: 'window-pane',
  kind: 'pane',
  profileId: '0000000001',
  projectId: '0000000002',
} as DesktopWindowIdentity;

describe('where Back goes from a conversation (memory and history M10b)', () => {
  it('goes back in history whenever there is an earlier entry', () => {
    for (const identity of [null, undefined, host, project, pane])
      for (const idx of [1, 2, 40])
        expect(backTarget({ idx, identity }), `${identity?.kind} ${idx}`).toEqual({
          kind: 'history',
        });
  });

  it('returns a project or pane window with no earlier entry to its project', () => {
    for (const identity of [project, pane])
      for (const idx of [0, undefined, null, 'x', -1, Number.NaN])
        expect(backTarget({ idx, identity }), `${identity.kind} ${String(idx)}`).toEqual({
          kind: 'project',
          route: '/project/0000000002',
        });
  });

  it('goes home from the host window or a browser tab with no earlier entry', () => {
    for (const identity of [host, null, undefined])
      for (const idx of [0, undefined, null, 'x'])
        expect(backTarget({ idx, identity }), `${identity?.kind} ${String(idx)}`).toEqual({
          kind: 'home',
        });
  });
});
