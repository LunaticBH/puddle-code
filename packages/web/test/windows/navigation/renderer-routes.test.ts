import { describe, expect, it } from 'vitest';
import {
  HISTORY_LINK_AGENT_PATTERN,
  HISTORY_LINK_REF_CHARS,
  type DesktopWindowIdentity,
} from '@puddle/shared';
import {
  APPROVED_ROUTES_LIMIT,
  ARCHIVE_ROUTE,
  ApprovedRoutes,
  CONVERSATION_ROUTE,
  projectReturnRoute,
  rendererOnlyRoute,
} from '../../../src/features/windows/navigation/renderer-routes';

const UUID = '0b6c3f4e-8a2d-4f1c-9e7b-5d3a1c2b4e6f';
const host: DesktopWindowIdentity = { id: 'window-host', kind: 'host' };
const project: DesktopWindowIdentity = {
  id: 'window-project',
  kind: 'project',
  profileId: '0000000001',
  projectId: '0000000002',
};
const pane: DesktopWindowIdentity = {
  id: 'window-pane',
  kind: 'pane',
  profileId: '0000000001',
  projectId: '0000000002',
};

describe('renderer-only routes (memory and history M10b)', () => {
  it('match the archive and a conversation', () => {
    for (const path of [
      '/archive',
      `/archive/${UUID}`,
      '/conversation/claude-code/preview-conversation',
      '/conversation/a/b',
      '/conversation/codex/0198c2a4-1b2c-7d3e-8f40-123456789abc',
      `/conversation/${'a'.repeat(64)}/${'x'.repeat(128)}`,
      '/conversation/claude-code/a.b_c-D9',
    ])
      expect(rendererOnlyRoute(path), path).toBe(true);
    expect(ARCHIVE_ROUTE.test(`/archive/${UUID}`)).toBe(true);
    expect(CONVERSATION_ROUTE.test('/conversation/claude-code/preview-ref')).toBe(true);
  });

  it('refuse everything else', () => {
    for (const path of [
      '/conversation',
      '/conversation/',
      '/conversation/a',
      '/conversation/a/',
      '/conversation/a/b/c',
      '/archive/xyz',
      '/archive/',
      '/conversation/A/b',
      `/conversation/a/${'x'.repeat(129)}`,
      `/conversation/${'a'.repeat(65)}/b`,
      '/conversation/-a/b',
      '/conversation/a/a%2Fb',
      '/',
      '/project/0000000002',
      `/project/0000000002/session/${UUID}`,
      '/settings',
    ])
      expect(rendererOnlyRoute(path), path).toBe(false);
  });

  it('bound the agent and the ref as the shared link grammar does', () => {
    expect(HISTORY_LINK_REF_CHARS).toBe(128);
    for (const agent of ['a', 'a'.repeat(64), 'claude-code', '0x', 'a-'])
      expect(CONVERSATION_ROUTE.test(`/conversation/${agent}/r`)).toBe(
        HISTORY_LINK_AGENT_PATTERN.test(agent),
      );
    for (const agent of ['a'.repeat(65), 'A', '-a', ''])
      expect(CONVERSATION_ROUTE.test(`/conversation/${agent}/r`)).toBe(
        HISTORY_LINK_AGENT_PATTERN.test(agent),
      );
    expect(CONVERSATION_ROUTE.test(`/conversation/a/${'r'.repeat(HISTORY_LINK_REF_CHARS)}`)).toBe(
      true,
    );
    expect(
      CONVERSATION_ROUTE.test(`/conversation/a/${'r'.repeat(HISTORY_LINK_REF_CHARS + 1)}`),
    ).toBe(false);
  });

  it('remember at most 32 approved keys, oldest dropped first, a held key refreshed', () => {
    expect(APPROVED_ROUTES_LIMIT).toBe(32);
    const routes = new ApprovedRoutes();
    for (let n = 0; n < 32; n += 1) routes.add(`k${n}`);
    for (let n = 0; n < 32; n += 1) expect(routes.has(`k${n}`)).toBe(true);
    routes.add('k0');
    routes.add('k32');
    expect(routes.has('k0')).toBe(true);
    expect(routes.has('k1')).toBe(false);
    expect(routes.has('k32')).toBe(true);
    routes.add('k33');
    expect(routes.has('k2')).toBe(false);
    expect(routes.has('k0')).toBe(true);
    expect(routes.size).toBe(32);
    expect(routes.has('never')).toBe(false);
  });

  it('return a project or pane window on a renderer-only route to its project', () => {
    for (const identity of [project, pane])
      for (const path of [
        '/archive',
        `/archive/${UUID}`,
        '/conversation/claude-code/preview-conversation',
      ])
        expect(projectReturnRoute(identity, path), `${identity.kind} ${path}`).toBe(
          '/project/0000000002',
        );
  });

  it('return nothing for the host window, no identity or a project route', () => {
    for (const path of [
      '/archive',
      `/archive/${UUID}`,
      '/conversation/claude-code/preview-conversation',
    ]) {
      expect(projectReturnRoute(host, path)).toBeNull();
      expect(projectReturnRoute(null, path)).toBeNull();
      expect(projectReturnRoute(undefined, path)).toBeNull();
    }
    for (const identity of [project, pane])
      for (const path of ['/project/0000000002', `/project/0000000002/session/${UUID}`])
        expect(projectReturnRoute(identity, path)).toBeNull();
  });
});
